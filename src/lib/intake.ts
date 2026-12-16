import { supabase } from "@/lib/supabase";
import { TEMPLATES, type Template } from "@/lib/intake-templates";
import type { PostgrestError } from "@supabase/supabase-js";
import { describeDbError } from "@/lib/errors";

/**
 * Intake questionnaires — the firm's side.
 *
 * The client's side lives in `intake-public.ts`, which imports nothing from
 * here on purpose: that file runs for someone with no account, and the two
 * should not be able to drift into sharing a query.
 */

export type QuestionType =
  | "text"
  | "long_text"
  | "number"
  | "yes_no"
  | "single_choice"
  | "multi_choice"
  | "date"
  | "file"
  | "consent"
  | "signature";

export const QUESTION_TYPE_LABEL: Record<QuestionType, string> = {
  text: "טקסט קצר",
  long_text: "טקסט ארוך",
  number: "מספר",
  yes_no: "כן / לא",
  single_choice: "בחירה אחת",
  multi_choice: "בחירה מרובה",
  date: "תאריך",
  file: "קובץ",
  consent: "הצהרה לאישור",
  signature: "חתימה",
};

/** A detail about the client that a short-text answer supplies. */
export type ClientField = "name" | "phone" | "national_id" | "email";

export const CLIENT_FIELD_LABEL: Record<ClientField, string> = {
  name: "שם מלא",
  phone: "טלפון נייד",
  national_id: "מספר זהות",
  email: "אימייל",
};

export type IntakeQuestion = {
  id: string;
  position: number;
  type: QuestionType;
  label: string;
  help: string | null;
  /** For a consent question: the text being agreed to. */
  body: string | null;
  required: boolean;
  options: string[] | null;
  /** Show this only when that question was answered with depends_on_value. */
  depends_on_question_id: string | null;
  depends_on_value: string | null;
  /**
   * Which detail about the client this answer is. How a questionnaire sent to
   * nobody finds or opens its client, and how "[שם הלקוחות]" in a document to
   * sign gets filled.
   */
  fills: ClientField | null;
};

export type IntakeForm = {
  id: string;
  name: string;
  intro: string | null;
  is_default: boolean;
  created_at: string;
};

export type IntakeStatus = "sent" | "opened" | "partial" | "submitted" | "revoked";

export const INTAKE_STATUS_LABEL: Record<IntakeStatus, string> = {
  sent: "נשלח",
  opened: "נפתח",
  // Named for what the firm has to do about it, not for the state machine.
  partial: "חסרים מסמכים",
  submitted: "הוגש",
  revoked: "בוטל",
};

export type ClientIntake = {
  id: string;
  token: string;
  /**
   * Null while the questionnaire is out to somebody who is not a client yet.
   * A row that has one and still cannot name a client is pointing at a card
   * that was deleted — a different thing, and it reads differently.
   */
  client_id: string | null;
  status: IntakeStatus;
  expires_at: string;
  opened_at: string | null;
  submitted_at: string | null;
  /**
   * When the client drew their signature, which is not when they finished the
   * form: a questionnaire still waiting on documents was signed all the same,
   * and the document they signed is dated from here.
   */
  signed_at: string | null;
  /** Where from, as a signature record is expected to say. */
  signed_ip: string | null;
  created_at: string;
  /** When somebody at the firm said they had looked at the answers. */
  reviewed_at: string | null;
  /**
   * For one sent before there was a client: how its answers found their card —
   * opened new, or matched to somebody already here and by what.
   */
  client_resolution: "created" | "national_id" | "phone" | null;
  /**
   * The identity number the client gave, when it is not the one on their
   * card. The card is left alone; which of the two is right is the firm's to
   * decide, and it cannot decide what it is not told.
   */
  id_mismatch: string | null;
  form: { id: string; name: string } | null;
};

export type IntakeAnswer = {
  question_id: string;
  value_text: string | null;
  value_number: number | null;
  value_date: string | null;
  value_json: unknown;
  /** Documents only: attached, still coming, or not applicable. */
  status: "provided" | "later" | "not_applicable" | null;
};

export function intakeLink(token: string): string {
  return `${window.location.origin}${import.meta.env.BASE_URL}?intake=${token}`;
}

// ------------------------------------------------------------------ forms

export async function listForms(): Promise<IntakeForm[]> {
  const { data, error } = await supabase
    .from("intake_forms")
    .select("id, name, intro, is_default, created_at")
    .order("created_at", { ascending: true });
  if (error) throw new Error(describeDbError(error));
  return data ?? [];
}

export async function listQuestions(formId: string): Promise<IntakeQuestion[]> {
  const { data, error } = await supabase
    .from("intake_questions")
    .select(
      "id, position, type, label, help, body, required, options, depends_on_question_id, depends_on_value, fills",
    )
    .eq("form_id", formId)
    .order("position", { ascending: true });
  if (error) throw new Error(describeDbError(error));
  return (data ?? []) as IntakeQuestion[];
}

export async function createForm(orgId: string, name: string, intro: string): Promise<string> {
  const { data, error } = await supabase
    .from("intake_forms")
    .insert({ org_id: orgId, name: name.trim(), intro: intro.trim() || null })
    .select("id")
    .single();
  if (error) throw new Error(describeDbError(error));
  return data.id;
}

export async function addQuestion(input: {
  org_id: string;
  form_id: string;
  position: number;
  type: QuestionType;
  label: string;
  help?: string;
  body?: string;
  required: boolean;
  options: string[];
  fills?: ClientField | null;
  // Returns the new id, because a condition has to point at a question that
  // does not exist until this call has run.
}): Promise<string> {
  const needsOptions = input.type === "single_choice" || input.type === "multi_choice";
  const { data, error } = await supabase.from("intake_questions").insert({
    org_id: input.org_id,
    form_id: input.form_id,
    position: input.position,
    type: input.type,
    label: input.label.trim(),
    help: input.help?.trim() || null,
    body: input.type === "consent" ? input.body?.trim() || null : null,
    required: input.required,
    options: needsOptions ? input.options.filter((o) => o.trim()) : null,
    fills: input.type === "text" ? (input.fills ?? null) : null,
  })
    .select("id")
    .single();
  if (error) throw new Error(describeQuestionError(error));
  return data.id;
}

/** Correcting a question after seeing how a client read it. */
export async function updateQuestion(
  id: string,
  patch: {
    type: QuestionType;
    label: string;
    help: string;
    body: string;
    required: boolean;
    options: string[];
    depends_on_question_id: string | null;
    depends_on_value: string | null;
    fills: ClientField | null;
  },
): Promise<void> {
  const needsOptions = patch.type === "single_choice" || patch.type === "multi_choice";
  const { error } = await supabase
    .from("intake_questions")
    .update({
      type: patch.type,
      label: patch.label.trim(),
      help: patch.help.trim() || null,
      body: patch.type === "consent" ? patch.body.trim() || null : null,
      required: patch.required,
      options: needsOptions ? patch.options.filter((o) => o.trim()) : null,
      depends_on_question_id: patch.depends_on_question_id,
      depends_on_value: patch.depends_on_question_id ? patch.depends_on_value : null,
      fills: patch.type === "text" ? patch.fills : null,
    })
    .eq("id", id);
  if (error) throw new Error(describeQuestionError(error));
}

/**
 * Every form asks for the identity number, and the database keeps it that way:
 * it is how a client is told apart from a namesake.
 */
const ID_QUESTION_REQUIRED = "שאלת מספר הזהות היא חובה בכל שאלון — כך מזהים את הלקוח בוודאות. אפשר לשנות את הניסוח שלה, לא להסיר אותה.";

function describeQuestionError(error: PostgrestError): string {
  if (error.message.includes("ID_QUESTION_REQUIRED")) return ID_QUESTION_REQUIRED;
  if (error.message.includes("intake_choice_has_options")) {
    return "שאלת בחירה צריכה לפחות אפשרות אחת.";
  }
  // Two questions both claiming to be the client's phone would leave the
  // database guessing which one to call.
  if (error.message.includes("intake_questions_one_per_field")) {
    return "כבר יש בשאלון שאלה אחרת שמסומנת כך. בטל את הסימון שם קודם.";
  }
  if (error.message.includes("intake_fills_is_short_text")) {
    return "רק שאלת טקסט קצר יכולה למלא פרט של הלקוח.";
  }
  return describeDbError(error);
}

/**
 * Moving a question up or down.
 *
 * Both rows are written in one request so the unique constraint on (form,
 * position) sees the finished pair rather than the half-swapped middle — which
 * is why that constraint is deferred.
 */

/**
 * Writes a whole order at once.
 *
 * Used when a condition needs its parent above it. Renumbering everything is
 * simpler than working out the smallest change, and the unique constraint is
 * deferred, so the finished order is what gets checked.
 */
export async function reorderQuestions(
  formId: string,
  ordered: IntakeQuestion[],
): Promise<void> {
  // A definer function rather than an upsert. An upsert is an insert, and row
  // level security judged it as one — against a proposed row with no org_id,
  // which belongs to no firm and is refused. Reordering is a renumbering of
  // rows that already exist, and the function checks the caller's role itself.
  const { error } = await supabase.rpc("set_question_order", {
    p_form_id: formId,
    p_ids: ordered.map((q) => q.id),
  });
  if (error) {
    const named = Object.keys(ORDER_TROUBLE).find((k) => error.message.includes(k));
    throw new Error(named ? ORDER_TROUBLE[named] : describeDbError(error));
  }
}

export { moveQuestion, orderForCondition, placeUnderParent } from "@/lib/question-order";

export async function updateForm(
  id: string,
  patch: { name: string; intro: string },
): Promise<void> {
  const { error } = await supabase
    .from("intake_forms")
    .update({ name: patch.name.trim(), intro: patch.intro.trim() || null })
    .eq("id", id);
  if (error) throw new Error(describeDbError(error));
}

/** What the database refuses, said in a way that names the next step. */
const ORDER_TROUBLE: Record<string, string> = {
  FORBIDDEN: "רק בעלים, עורך דין או מזכירה יכולים לשנות את סדר השאלות.",
  NOT_FOUND: "השאלון או אחת השאלות לא נמצאו. רענן ונסה שוב.",
  // The browser sent a partial list, which would leave the rest holding
  // positions that collide with the new ones.
  INCOMPLETE_ORDER: "הסדר שנשלח אינו מלא. רענן ונסה שוב.",
};

const QUESTION_TROUBLE: Record<string, string> = {
  // Removing it would set the condition on every question hanging off it to
  // null, quietly turning a question written for some clients into one every
  // client is asked. Deleting those too would throw away work nobody asked to
  // lose, so the choice is handed back.
  HAS_DEPENDENT_QUESTIONS:
    "יש שאלות שתלויות בתשובה לשאלה הזו. הסר אותן קודם, או שנה במה הן תלויות.",
  ID_QUESTION_REQUIRED: ID_QUESTION_REQUIRED,
};

export async function removeQuestion(id: string): Promise<void> {
  const { error } = await supabase.from("intake_questions").delete().eq("id", id);
  if (error) {
    const named = Object.keys(QUESTION_TROUBLE).find((k) => error.message.includes(k));
    throw new Error(named ? QUESTION_TROUBLE[named] : describeDbError(error));
  }
}

// ------------------------------------------------------------------ sending

export async function listClientIntakes(clientId: string): Promise<ClientIntake[]> {
  const { data, error } = await supabase
    .from("client_intakes")
    .select(INTAKE_COLUMNS)
    .eq("client_id", clientId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(describeDbError(error));
  return (data ?? []).map((row) => {
    const f = (row as Record<string, unknown>).form;
    return {
      ...(row as unknown as ClientIntake),
      form: Array.isArray(f) ? ((f[0] as ClientIntake["form"]) ?? null) : (f as ClientIntake["form"]),
    };
  });
}

const INTAKE_COLUMNS =
  "id, token, client_id, status, expires_at, opened_at, submitted_at, signed_at, signed_ip, created_at, reviewed_at, client_resolution, id_mismatch, form:intake_forms(id, name)";

export type SentIntake = { intake: ClientIntake; reused: boolean };

/**
 * Sending a questionnaire, or handing back the one already out there.
 *
 * A second live link for the same client and form is worse than useless: they
 * would hold two, the answers would split between them, and whichever they
 * found first would probably be the wrong one. So an existing link that still
 * works is returned as it is, and a new one is minted only when there is none.
 */
export async function sendIntake(
  orgId: string,
  clientId: string,
  formId: string,
): Promise<SentIntake> {
  const { data: live, error: findError } = await supabase
    .from("client_intakes")
    .select(INTAKE_COLUMNS)
    .eq("client_id", clientId)
    .eq("form_id", formId)
    .in("status", ["sent", "opened", "partial"])
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(1);
  if (findError) throw new Error(describeDbError(findError));

  if (live && live.length > 0) {
    return { intake: shapeIntake(live[0]), reused: true };
  }

  const { data, error } = await supabase
    .from("client_intakes")
    .insert({ org_id: orgId, client_id: clientId, form_id: formId })
    .select(INTAKE_COLUMNS)
    .single();
  if (error) throw new Error(describeDbError(error));
  return { intake: shapeIntake(data), reused: false };
}

/**
 * A questionnaire for somebody who is not a client yet.
 *
 * Always a new link: there is nobody to find an existing one for. The answers
 * open the client card — or find the one already here — when they come back,
 * which is why the form has to ask for a name, a phone and an identity number.
 */
export async function sendLeadIntake(orgId: string, formId: string): Promise<ClientIntake> {
  const { data, error } = await supabase
    .from("client_intakes")
    .insert({ org_id: orgId, form_id: formId })
    .select(INTAKE_COLUMNS)
    .single();
  if (error) {
    if (error.message.includes("FORM_CANNOT_OPEN_CLIENT")) {
      throw new Error(
        "כדי לשלוח שאלון למי שעדיין אינו לקוח, השאלון צריך לשאול שם מלא, טלפון נייד ומספר זהות — " +
          "בשאלות טקסט קצר שמסומנות כך ושאינן תלויות בתשובה אחרת. סמן אותן בעריכת השאלון.",
      );
    }
    throw new Error(describeDbError(error));
  }
  return shapeIntake(data);
}

/** Whether a form can go out before there is a client, and if not, what it lacks. */
export function leadReadiness(questions: IntakeQuestion[]): ClientField[] {
  const asked = (f: ClientField) =>
    questions.some((q) => q.fills === f && q.type === "text" && !q.depends_on_question_id);
  return (["name", "phone", "national_id"] as const).filter((f) => !asked(f));
}

function shapeIntake(row: unknown): ClientIntake {
  const f = (row as Record<string, unknown>).form;
  return {
    ...(row as ClientIntake),
    form: Array.isArray(f) ? ((f[0] as ClientIntake["form"]) ?? null) : (f as ClientIntake["form"]),
  };
}

/**
 * Pulling a link back.
 *
 * Not a delete: the fact that a client was asked, and when, is part of the
 * record even after the link stops working.
 */
export async function revokeIntake(id: string): Promise<void> {
  const { error } = await supabase
    .from("client_intakes")
    .update({ status: "revoked", revoked_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(describeDbError(error));
}

/**
 * Closing the identity-number warning.
 *
 * The flag was written once, when the answers came in, and nothing could ever
 * clear it: a red notice telling the firm to check a document, left standing
 * on the screen after the document had been checked -- and on questionnaires
 * already cancelled. Checking it is a human act, so closing it is a button.
 *
 * The number itself goes. What was reported is in the answers, which are kept;
 * keeping it here too would only put it back on screen tomorrow.
 */
export async function clearIdMismatch(id: string): Promise<void> {
  const { data, error } = await supabase
    .from("client_intakes")
    .update({ id_mismatch: null })
    .eq("id", id)
    .select("id");
  if (error) throw new Error(describeDbError(error));
  // An intern may read the questionnaire and not write to it, and an update
  // that matches no row comes back without an error. Said out loud, because a
  // button that quietly does nothing is worse than one that refuses.
  if ((data ?? []).length === 0) {
    throw new Error("אין לך הרשאה להסיר את ההערה. בקש מעורך דין או מבעל המשרד.");
  }
}

export type IntakeOverview = ClientIntake & {
  client: { id: string; name: string } | null;
  /** What the check run before opening the client found, when one was run. */
  conflict: { hit_count: number } | null;
};

/**
 * Every questionnaire the firm has out, across all clients.
 *
 * The builder answers "what do we ask"; this answers "who owes us what", which
 * is the question somebody actually opens this screen with.
 */
export async function listAllIntakes(): Promise<IntakeOverview[]> {
  const { data, error } = await supabase
    .from("client_intakes")
    .select(
      "id, token, client_id, status, expires_at, opened_at, submitted_at, created_at, reviewed_at, client_resolution, id_mismatch, client:clients(id, name), form:intake_forms(id, name), conflict:conflict_checks(hit_count)",
    )
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw new Error(describeDbError(error));

  const one = <T,>(v: unknown): T | null =>
    Array.isArray(v) ? ((v[0] as T) ?? null) : ((v as T) ?? null);

  return (data ?? []).map((row) => ({
    ...(row as unknown as IntakeOverview),
    client: one((row as Record<string, unknown>).client),
    form: one((row as Record<string, unknown>).form),
    conflict: one((row as Record<string, unknown>).conflict),
  }));
}

export type ArrivedIntake = {
  id: string;
  submitted_at: string;
  client: { id: string; name: string } | null;
  form: { name: string } | null;
};

/**
 * Questionnaires that came back and nobody has looked at yet.
 *
 * The banner's whole job. Row level security scopes it to the firm, so no
 * org filter is needed here — the same reason every other list in this file
 * omits one.
 */
export async function listArrivedIntakes(): Promise<ArrivedIntake[]> {
  const { data, error } = await supabase
    .from("client_intakes")
    .select("id, submitted_at, client:clients(id, name), form:intake_forms(name)")
    .eq("status", "submitted")
    .is("reviewed_at", null)
    .order("submitted_at", { ascending: false })
    .limit(20);
  if (error) throw new Error(describeDbError(error));

  const one = <T,>(v: unknown): T | null =>
    Array.isArray(v) ? ((v[0] as T) ?? null) : ((v as T) ?? null);

  return (data ?? []).map((row) => ({
    ...(row as unknown as ArrivedIntake),
    client: one((row as Record<string, unknown>).client),
    form: one((row as Record<string, unknown>).form),
  }));
}

/**
 * Marking one as looked at.
 *
 * Writes reviewed_at only. notified_at belongs to the mail job, and a banner
 * that silences tomorrow's email would lose a client's documents in a busy
 * week — the same trap as the diary's reminded_at.
 */
export async function markIntakeReviewed(id: string): Promise<void> {
  const { data: who } = await supabase.auth.getUser();
  const { error } = await supabase
    .from("client_intakes")
    .update({ reviewed_at: new Date().toISOString(), reviewed_by: who.user?.id })
    .eq("id", id);
  if (error) throw new Error(describeDbError(error));
}

/**
 * A look at a file the client sent with their questionnaire, for five minutes.
 *
 * It lives in the bucket the link uploads to, not in the firm's own, and the
 * firm reads it from there rather than from the copy on the card: the answer
 * row names this path, and that is the file that was attached to this
 * signature.
 */
export async function signatureUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from("intake-uploads")
    .createSignedUrl(path, 300);
  if (error || !data) throw new Error("לא הצלחנו לפתוח את קובץ החתימה.");
  return data.signedUrl;
}

export async function listAnswers(intakeId: string): Promise<IntakeAnswer[]> {
  const { data, error } = await supabase
    .from("intake_answers")
    .select("question_id, value_text, value_number, value_date, value_json, status")
    .eq("intake_id", intakeId);
  if (error) throw new Error(describeDbError(error));
  return data ?? [];
}

/** How an answer reads once it is back with the firm. */
export function answerText(question: IntakeQuestion, answer: IntakeAnswer | undefined): string {
  if (!answer) return "—";
  switch (question.type) {
    case "number":
      return answer.value_number === null ? "—" : String(answer.value_number);
    case "date":
      return answer.value_date ? new Date(answer.value_date).toLocaleDateString("he-IL") : "—";
    case "yes_no":
      return answer.value_text === "yes" ? "כן" : answer.value_text === "no" ? "לא" : "—";
    case "multi_choice":
      return Array.isArray(answer.value_json) && answer.value_json.length > 0
        ? (answer.value_json as string[]).join(" · ")
        : "—";
    case "consent":
      // What was recorded is the wording accepted, which can be long. The list
      // says that it was accepted; the wording is in the answer itself.
      return answer.value_text ? "אושר" : "—";
    case "signature":
      return Array.isArray(answer.value_json) && answer.value_json.length > 0 ? "נחתם" : "—";
    case "file":
      // What the client said about it, which is the part the firm acts on: a
      // count of zero and "does not apply to me" mean very different things.
      if (answer.status === "later") return "אין לו כרגע — ישלח בהמשך";
      if (answer.status === "not_applicable") return "לא רלוונטי";
      if (!Array.isArray(answer.value_json) || answer.value_json.length === 0) return "—";
      // "1 קבצים" is not Hebrew.
      return answer.value_json.length === 1
        ? "קובץ אחד"
        : `${answer.value_json.length} קבצים`;
    default:
      return answer.value_text || "—";
  }
}

export type OutstandingIntake = {
  id: string;
  token: string;
  client: { id: string; name: string } | null;
  form: { name: string } | null;
  /** The documents the client said were coming, by the label they were asked under. */
  documents: string[];
};

/**
 * Who still owes which documents, named.
 *
 * A count of questionnaires missing documents tells the firm a number and
 * nothing it can act on: not which client, not what to chase, not whether it
 * is one form or four. Chasing a document means picking up the phone and
 * saying its name, so the list has to carry the name.
 *
 * Two queries rather than one nested filter: the answers carry their question
 * labels, and matching them to intakes here keeps a client with nothing
 * outstanding from disappearing on a join technicality.
 */
export async function listOutstandingDocuments(): Promise<OutstandingIntake[]> {
  const { data: intakes, error: intakeError } = await supabase
    .from("client_intakes")
    .select("id, token, client:clients(id, name), form:intake_forms(name)")
    .eq("status", "partial")
    .order("created_at", { ascending: false })
    .limit(50);
  if (intakeError) throw new Error(describeDbError(intakeError));

  const ids = (intakes ?? []).map((i) => (i as { id: string }).id);
  if (ids.length === 0) return [];

  const { data: owed, error: owedError } = await supabase
    .from("intake_answers")
    .select("intake_id, question:intake_questions(label, position)")
    .eq("status", "later")
    .in("intake_id", ids);
  if (owedError) throw new Error(describeDbError(owedError));

  const one = <T,>(v: unknown): T | null =>
    Array.isArray(v) ? ((v[0] as T) ?? null) : ((v as T) ?? null);

  // Kept in the order the client was asked, so the list reads like the form
  // rather than like whatever order the rows came back in.
  const byIntake = new Map<string, { label: string; position: number }[]>();
  for (const row of owed ?? []) {
    const r = row as Record<string, unknown>;
    const q = one<{ label: string; position: number }>(r.question);
    if (!q) continue;
    const id = r.intake_id as string;
    byIntake.set(id, [...(byIntake.get(id) ?? []), q]);
  }

  return (intakes ?? [])
    .map((row) => {
      const r = row as Record<string, unknown>;
      return {
        id: r.id as string,
        token: r.token as string,
        client: one<{ id: string; name: string }>(r.client),
        form: one<{ name: string }>(r.form),
        documents: (byIntake.get(r.id as string) ?? [])
          .sort((a, b) => a.position - b.position)
          .map((q) => q.label),
      };
    })
    // A partial intake with nothing outstanding is a contradiction the firm
    // cannot act on, so it is not shown as work.
    .filter((i) => i.documents.length > 0);
}

// -------------------------------------------------- a template becomes a form

/**
 * Write a template into a firm as a form of its own.
 *
 * The rows it creates belong to that firm and to nobody else, so what the firm
 * does to them afterwards -- rewording, reordering, deleting -- stays inside
 * it. Two firms seeded from the same template drift apart the moment either
 * one edits.
 *
 * Three passes, because the shape forces it: a question cannot point at a
 * condition that has no id yet, and the identity-number question is already
 * in the form before the template's own questions arrive.
 */
export async function buildFormFromTemplate(
  orgId: string,
  template: Template,
): Promise<string> {
  const formId = await createForm(orgId, template.name, template.intro);
  try {
    // Every form is born with its identity-number question. A template that
    // asks for the number too uses that one, in its own place, rather than
    // asking twice.
    const [born] = await listQuestions(formId);

    const created: string[] = [];
    for (const [i, q] of template.questions.entries()) {
      if (q.fills === "national_id" && born) {
        // The template owns whatever it states, and nothing more. A field it
        // leaves out keeps what the form was born with -- which is how the
        // default explanation of the check digit and passports survives a
        // template that says nothing about it. Reusing the row silently, as
        // this once did, meant a template could reword the identity question
        // and be ignored.
        const reworded = q.label !== born.label;
        const rehelped = q.help !== undefined && q.help !== born.help;
        if (reworded || rehelped) {
          await updateQuestion(born.id, {
            type: born.type,
            label: q.label,
            help: q.help ?? born.help ?? "",
            body: "",
            // Forced by the database on this question either way; sent so the
            // update carries the row's real state rather than a guess.
            required: true,
            options: [],
            depends_on_question_id: null,
            depends_on_value: null,
            fills: "national_id",
          });
        }
        created.push(born.id);
        continue;
      }
      created.push(
        await addQuestion({
          org_id: orgId,
          form_id: formId,
          position: i + 1,
          type: q.type,
          label: q.label,
          help: q.help,
          body: q.body,
          required: q.required,
          options: q.options ?? [],
          fills: q.fills ?? null,
        }),
      );
    }
    if (born && template.questions.some((q) => q.fills === "national_id")) {
      await reorderQuestions(
        formId,
        created.map((id) => ({ id }) as IntakeQuestion),
      );
    }
    for (const [i, q] of template.questions.entries()) {
      if (!q.dependsOn) continue;
      await updateQuestion(created[i], {
        type: q.type,
        label: q.label,
        help: q.help ?? "",
        body: q.body ?? "",
        required: q.required,
        options: q.options ?? [],
        depends_on_question_id: created[q.dependsOn - 1],
        depends_on_value: q.dependsValue ?? null,
        fills: q.fills ?? null,
      });
    }
    return formId;
  } catch (e) {
    // Dozens of calls, any of which can fail. A half-written form is worse
    // than none: the builder hides a template once a form carries its name,
    // so the firm would be left unable to make the real thing.
    //
    // Soft, not hard. There is no delete grant on intake_forms, so a delete
    // here would match nothing and report no error -- the broken form would
    // survive the cleanup meant to remove it. Setting deleted_at is an
    // update, which the firm may do, and the read policy hides the row.
    const { error } = await supabase
      .from("intake_forms")
      .update({ deleted_at: new Date().toISOString() })
      .eq("id", formId);
    if (error) {
      throw new Error(
        `${e instanceof Error ? e.message : String(e)} ` +
          `(ונשאר שאלון חלקי בשם "${template.name}" — אפשר למחוק אותו ידנית)`,
      );
    }
    throw e;
  }
}

/**
 * What a brand-new firm starts with.
 *
 * Seeded rather than left empty, so the first client link can go out the same
 * day. Each form is the firm's own copy from the first second.
 *
 * Returns how many were written. A template that fails is skipped rather than
 * taking the others down with it -- a firm with one questionnaire is still a
 * working firm, and the builder can add the rest with one click.
 */
export async function seedStarterForms(orgId: string): Promise<number> {
  let made = 0;
  for (const template of TEMPLATES) {
    try {
      await buildFormFromTemplate(orgId, template);
      made += 1;
    } catch {
      // Deliberately swallowed: see above.
    }
  }
  return made;
}
