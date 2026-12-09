/**
 * Filling the bracketed fields in a document the client signs.
 *
 * A firm writes its power of attorney once, the way it has always written it:
 * "אני הח"מ, [שם הלקוחות ומספר זהות] ממנה ... עוה"ד [שם העו"ד] ... [חלקה] [בגוש]".
 * Each bracket is filled from what is already known — who the client said
 * they are, which lawyer sent the link, what the client answered about the
 * property, today's date — so the text the client reads and agrees to is the
 * finished document, not a form with holes in it.
 *
 * Imports nothing. The client's screen and the firm's builder both need it,
 * and the client's side must not reach into the firm's modules.
 *
 * The brackets are read the way a person reads them, by the words inside, not
 * by a fixed vocabulary of codes. Nobody at a firm is going to learn that the
 * lawyer's name is {{lawyer}}; they already wrote [שם העו"ד].
 */

/** What a question in the form fills in about the client, if anything. */
export type ClientField = "name" | "phone" | "national_id" | "email";

export type TemplateQuestion = {
  id: string;
  label: string;
  type: string;
  fills?: ClientField | null;
};

export type TemplateContext = {
  questions: TemplateQuestion[];
  /** The client's answers so far, by question id, in the shape the form holds them. */
  answers: Record<string, unknown>;
  /**
   * From the client card, when the link was sent to an existing client. Only
   * the name: the identity number is not sent to the browser, because whoever
   * holds a forwarded link would read it. It reaches the document by being
   * answered.
   */
  clientName?: string | null;
  /** Whoever sent the link. */
  lawyerName?: string | null;
  today: Date;
};

/** Where a field's value comes from — shown to the firm, so it can trust the fill. */
export type FieldSource =
  | "client_name_and_id"
  | "client_name"
  | "client_id"
  | "phone"
  | "email"
  | "lawyer"
  | "date"
  | "answer"
  | "unknown";

export type Piece =
  | { kind: "text"; text: string }
  | {
      kind: "field";
      token: string;
      source: FieldSource;
      /** Null until there is something to put there. */
      value: string | null;
      /**
       * The question this field reads, or for a detail about the client, the
       * question that would supply the part still missing. Lets the screen
       * send somebody to the answer a document is waiting on.
       */
      questionId?: string;
    };

const BRACKET = /\[([^[\]\n]{1,80})\]/g;

/** The types whose answer is a value that can sit in a sentence. */
const READABLE = new Set([
  "text",
  "long_text",
  "number",
  "date",
  "yes_no",
  "single_choice",
  "multi_choice",
]);

/**
 * Hebrew folded for comparison: final letters written plainly, punctuation and
 * quote marks gone. "עו"ד", "עו״ד" and "עוד" are the same word to the person
 * who typed any of them.
 */
export function fold(text: string): string {
  return text
    .replace(/[ךםןףץ]/g, (c) => ({ ך: "כ", ם: "מ", ן: "נ", ף: "פ", ץ: "צ" })[c] ?? c)
    .replace(/[^\p{L}\p{N}\s/]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** One leading prefix letter off, if what is left is still a word. */
function unprefixed(word: string): string {
  return word.length >= 4 && "והבכלמש".includes(word[0]) ? word.slice(1) : word;
}

function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  for (const w of fold(text).split(" ")) {
    if (!w) continue;
    words.add(w);
    words.add(unprefixed(w));
    // Short words carry prefixes too — "השם" is "שם" — and here the bare form
    // is only ever looked up, never matched as a substring, so taking one
    // letter off a three-letter word cannot turn it into a syllable that
    // matches something else.
    if (w.length === 3 && "והבכלמש".includes(w[0])) words.add(w.slice(1));
  }
  return words;
}

const hasAny = (words: Set<string>, ...options: string[]) => options.some((o) => words.has(o));

/**
 * What a bracket is asking for, without looking at any answers.
 *
 * Order matters. "[שם העו"ד]" mentions a name and a lawyer, and is the lawyer's
 * name; "[שם הלקוחות ומספר זהות]" mentions a name and an identity number, and
 * wants both.
 */
export function classify(
  token: string,
  questions: TemplateQuestion[],
): { source: FieldSource; questionId?: string } {
  const raw = token.trim();
  const words = wordsOf(raw);

  if (/d{1,2}\s*\/\s*m{1,2}\s*\/\s*y{2,4}/i.test(raw) || hasAny(words, "תאריכ")) {
    return { source: "date" };
  }
  if (hasAny(words, "עוד", "עוהד", "עורכ", "עורכי", "הדינ")) {
    return { source: "lawyer" };
  }

  const name = hasAny(words, "שמ");
  const id = hasAny(words, "זהות", "תז", "תעודת");
  if (name && id) return { source: "client_name_and_id" };
  if (id) return { source: "client_id" };
  if (hasAny(words, "טלפונ", "נייד")) return { source: "phone" };
  if (hasAny(words, "מייל", "אימייל", "דואל")) return { source: "email" };
  if (name && hasAny(words, "לקוח", "לקוחות", "מלא", "המלא")) return { source: "client_name" };

  // Anything else is a question the client answers in the same form — [גוש],
  // [בגוש], [חלקה] — matched to its label, exactly first, then by word.
  const readable = questions.filter((q) => READABLE.has(q.type));
  const wanted = [fold(raw), unprefixed(fold(raw))];

  for (const w of wanted) {
    const exact = readable.find((q) => fold(q.label) === w);
    if (exact) return { source: "answer", questionId: exact.id };
  }
  for (const w of wanted) {
    const byWord = readable.find((q) => wordsOf(q.label).has(w));
    if (byWord) return { source: "answer", questionId: byWord.id };
  }

  return { source: "unknown" };
}

function answerAsText(question: TemplateQuestion, value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (Array.isArray(value)) return value.length > 0 ? value.join(", ") : null;
  const text = String(value).trim();
  if (!text) return null;
  if (question.type === "yes_no") return text === "yes" ? "כן" : text === "no" ? "לא" : null;
  if (question.type === "date") {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : text;
  }
  return text;
}

/** Today as a signature line writes it, in Israel whatever the device thinks. */
export function formatDate(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jerusalem",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")}`;
}

/** The question that asks for a detail about the client, if the form has one. */
const askedFor = (ctx: TemplateContext, field: ClientField) =>
  ctx.questions.find((x) => x.fills === field)?.id;

/** The client's own answer about themselves, falling back to the client card. */
function clientValue(ctx: TemplateContext, field: ClientField): string | null {
  const q = ctx.questions.find((x) => x.fills === field);
  const answered = q ? answerAsText(q, ctx.answers[q.id]) : null;
  if (answered) return answered;
  if (field === "name") return ctx.clientName?.trim() || null;
  return null;
}

/** A lawyer's title at the very start of a name, with the name after it. */
const TITLED = /^(?:עו["״']?ד|עוה["״']?ד|עורך הדין|עורכת הדין)\s+(?=\S)/;

/**
 * The lawyer's name, without a title the sentence has already said.
 *
 * A firm writes "מייפה את כוחו של עוה\"ד [שם העו\"ד]" and signs in as
 * "עו\"ד דניאל שמעונוב", and the two together read "עוה\"ד עו\"ד דניאל". Neither
 * side is wrong, so the second copy of the title goes rather than either of
 * them being told to write it differently. A bracket standing on its own
 * keeps the title: there the name alone would lose it.
 */
function lawyerAfter(before: string, name: string): string {
  const last = fold(before).split(" ").pop() ?? "";
  if (!["עוד", "עוהד", "הדינ"].includes(last)) return name;
  return name.replace(TITLED, "").trim() || name;
}

export function fillTemplate(body: string, ctx: TemplateContext): Piece[] {
  const pieces: Piece[] = [];
  let last = 0;

  for (const m of body.matchAll(BRACKET)) {
    const at = m.index ?? 0;
    if (at > last) pieces.push({ kind: "text", text: body.slice(last, at) });
    last = at + m[0].length;

    const token = m[1].trim();
    const { source, questionId } = classify(token, ctx.questions);

    let value: string | null = null;
    let waitsOn = questionId;
    switch (source) {
      case "date":
        value = formatDate(ctx.today);
        break;
      case "lawyer": {
        const named = ctx.lawyerName?.trim();
        value = named ? lawyerAfter(body.slice(0, at), named) : null;
        break;
      }
      case "client_name_and_id": {
        const n = clientValue(ctx, "name");
        const i = clientValue(ctx, "national_id");
        // Half known is written half filled. Dropping the missing half would
        // turn "name and identity number" into a name alone, and a signed
        // power of attorney would read as though nothing had been left out.
        value = n && i ? `${n}, ת.ז. ${i}` : n ? `${n}, ת.ז. [מספר זהות]` : i ? `[שם], ת.ז. ${i}` : null;
        waitsOn = !i ? askedFor(ctx, "national_id") ?? askedFor(ctx, "name") : askedFor(ctx, "name");
        break;
      }
      case "client_name":
        value = clientValue(ctx, "name");
        waitsOn = askedFor(ctx, "name");
        break;
      case "client_id":
        value = clientValue(ctx, "national_id");
        waitsOn = askedFor(ctx, "national_id");
        break;
      case "phone":
        value = clientValue(ctx, "phone");
        waitsOn = askedFor(ctx, "phone");
        break;
      case "email":
        value = clientValue(ctx, "email");
        waitsOn = askedFor(ctx, "email");
        break;
      case "answer": {
        const q = ctx.questions.find((x) => x.id === questionId);
        value = q ? answerAsText(q, ctx.answers[q.id]) : null;
        break;
      }
    }

    pieces.push({ kind: "field", token, source, value, questionId: waitsOn });
  }

  if (last < body.length) pieces.push({ kind: "text", text: body.slice(last) });
  return pieces;
}

/**
 * The document as agreed to, which is what is kept.
 *
 * A field nobody could fill keeps its bracket, so the record shows plainly that
 * it was blank when signed rather than pretending the sentence was complete.
 */
export function filledText(pieces: Piece[]): string {
  return pieces
    .map((p) => (p.kind === "text" ? p.text : p.value ?? `[${p.token}]`))
    .join("");
}

/** Every distinct bracket in a text and what it will be filled from. */
export function describeFields(
  body: string,
  questions: TemplateQuestion[],
): Array<{ token: string; source: FieldSource; questionId?: string }> {
  const seen = new Map<string, { token: string; source: FieldSource; questionId?: string }>();
  for (const m of body.matchAll(BRACKET)) {
    const token = m[1].trim();
    if (!seen.has(token)) seen.set(token, { token, ...classify(token, questions) });
  }
  return [...seen.values()];
}

/**
 * A hole somebody drew for a pen: "בקשר למקרקעין ברחוב ______ בעיר ____".
 *
 * A firm's template was written for paper, where a blank is a line to fill in
 * by hand. On a screen nothing fills it, because only brackets are filled —
 * and a client signed a power of attorney whose street and city were empty.
 * So a blank has to be turned into a bracket, and before that it has to be
 * seen, in the editor and from the list.
 *
 * Underscores, and a long run of dots, which is the other way a form draws a
 * line to write on. Three dots are an ellipsis in prose, and a dash between
 * words is punctuation, so neither counts.
 */
const BLANK = /[_＿]{3,}|\.{4,}/g;

/**
 * A line to sign on, not a detail to fill. "חתימה: ______" is complete as it
 * stands — the client signs elsewhere in the form — and a warning about it
 * would sit on the document for good with nothing to do about it.
 */
const SIGNING = new Set(["חתימה", "חתימת", "חתימות", "חתומ", "חותמ"]);

/**
 * Words that stand before a blank without naming it. "אני הח״מ ______" wants
 * a name, not a field called הח״מ, so this blank gets reported with no
 * one-click answer and the firm names it.
 */
const NEVER_A_FIELD = new Set([
  "אני", "אנו", "אנחנו", "הח", "החמ", "חמ", "הנני", "הואיל", "ואילו", "לכנ", "לפיככ",
  "של", "את", "ואת", "בינ", "לבינ", "כי", "על", "אשר", "כאשר", "עמ", "אצל",
  "אמ", "או", "גמ", "לא", "הוא", "היא", "הנ", "זה", "מול", "אחרי", "לפני",
]);

export type Blank = {
  /** Where the run sits in the text, so it can be replaced in place. */
  start: number;
  end: number;
  /** The words around it, so a person can tell which blank this is. */
  context: string;
  /**
   * The field name the words before it suggest. Null means nothing here is
   * safe to offer in one click: no word to go on, a word that names nothing,
   * or a name the text already uses — where filling both from one answer
   * would be right for one address written twice and wrong for two.
   */
  suggestion: string | null;
};

/**
 * A field name stripped of the prefix letters a sentence puts on it, for
 * comparison only. "וברחוב", "ברחוב" and "רחוב" are the same field to the
 * person who wrote any of them, and the text must not end up with two
 * brackets that quietly read one answer.
 */
function fieldKey(name: string): string {
  let key = fold(name);
  if (key.includes(" ")) return key;
  for (let i = 0; i < 2; i++) key = unprefixed(key);
  return key;
}

/** The last word before a point in the text, as it was written. */
function wordBefore(body: string, at: number, back = 1): string {
  const words = body.slice(0, at).trim().split(/\s+/);
  const word = words[words.length - back] ?? "";
  // Punctuation at the edges goes. A dot inside "ת.ז." stays: that is the word.
  return word.replace(/^[^\p{L}\p{N}]+/u, "").replace(/[^\p{L}\p{N}]+$/u, "");
}

export function findBlanks(body: string): Blank[] {
  // Ranges the engine already owns. A run inside one — "[____]" — is part of a
  // field, and replacing it would nest a bracket in a bracket.
  const brackets: Array<[number, number]> = [];
  const taken = new Set<string>();
  for (const m of body.matchAll(BRACKET)) {
    const at = m.index ?? 0;
    brackets.push([at, at + m[0].length]);
    taken.add(fieldKey(m[1].trim()));
  }

  const found: Blank[] = [];
  for (const m of body.matchAll(BLANK)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (brackets.some(([a, b]) => start < b && end > a)) continue;

    // Two words back as well: "חתימת הלקוח: ______" says what it is one word
    // further away than "חתימה: ______" does.
    const near = [wordBefore(body, start, 1), wordBefore(body, start, 2)];
    if (near.some((w) => w && SIGNING.has(fold(unprefixed(w))))) continue;

    const word = near[0];
    const bare = word ? unprefixed(word) : "";
    const letters = bare.replace(/[^\p{L}]/gu, "");
    const suggestion =
      letters.length >= 2 &&
      !NEVER_A_FIELD.has(fold(word)) &&
      !NEVER_A_FIELD.has(fieldKey(bare)) &&
      !taken.has(fieldKey(bare))
        ? bare
        : null;

    const before = body.slice(Math.max(0, start - 32), start).replace(/\s+/g, " ");
    const after = body.slice(end, end + 20).replace(/\s+/g, " ");
    found.push({
      start,
      end,
      context: `${start > 32 ? "…" : ""}${before}${m[0]}${after}${end + 20 < body.length ? "…" : ""}`,
      suggestion,
    });
  }

  // The same name twice is nobody's answer in particular. Both blanks keep
  // their warning and lose the button, so the firm names them apart.
  const counts = new Map<string, number>();
  for (const b of found) {
    if (b.suggestion) counts.set(fieldKey(b.suggestion), (counts.get(fieldKey(b.suggestion)) ?? 0) + 1);
  }
  return found.map((b) =>
    b.suggestion && (counts.get(fieldKey(b.suggestion)) ?? 0) > 1 ? { ...b, suggestion: null } : b,
  );
}

/** The same text with one blank written as a field, and nothing else touched. */
export function fillBlank(body: string, blank: Blank, token: string): string {
  return `${body.slice(0, blank.start)}[${token}]${body.slice(blank.end)}`;
}

/**
 * Whether a name is safe to turn into a field in one click, and what it would
 * read if it is not.
 *
 * A word lifted out of a sentence can land on a question that merely shares a
 * word with it. "דירה" finds "האם הדירה רשומה על שמך?", and the power of
 * attorney would quietly read "ובמספר דירה כן"; "מספר" finds "מספר תעודת
 * זהות" and would print an identity number into an address. A bracket filled
 * with the wrong thing is worse than one filled with nothing, because nothing
 * is what shows.
 *
 * So the click is offered only where the fill is beyond doubt: a detail the
 * system knows by itself, a question called exactly that, or nothing yet —
 * which the firm is then asked to add a question for.
 */
export function offerFor(
  token: string,
  questions: TemplateQuestion[],
): { ok: boolean; reads?: string } {
  const { source, questionId } = classify(token, questions);
  if (source !== "answer") return { ok: true };
  const q = questions.find((x) => x.id === questionId);
  if (q && fieldKey(q.label) === fieldKey(token)) return { ok: true };
  return { ok: false, reads: q?.label };
}
