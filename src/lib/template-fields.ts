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
