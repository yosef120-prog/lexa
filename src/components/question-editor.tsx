import { useState, type FormEvent } from "react";
import {
  CLIENT_FIELD_LABEL,
  QUESTION_TYPE_LABEL,
  type ClientField,
  type IntakeQuestion,
  type QuestionType,
} from "@/lib/intake";
import { describeFields, fillBlank, findBlanks, offerFor, type FieldSource } from "@/lib/template-fields";
import { Button, ErrorNote, Field } from "@/components/ui";

export type QuestionDraft = {
  type: QuestionType;
  label: string;
  help: string;
  body: string;
  required: boolean;
  options: string[];
  depends_on_question_id: string | null;
  depends_on_value: string | null;
  fills: ClientField | null;
};

export function draftFrom(q: IntakeQuestion): QuestionDraft {
  return {
    type: q.type,
    label: q.label,
    help: q.help ?? "",
    body: q.body ?? "",
    required: q.required,
    options: q.options ?? [],
    depends_on_question_id: q.depends_on_question_id,
    depends_on_value: q.depends_on_value,
    fills: q.fills,
  };
}

export const EMPTY_DRAFT: QuestionDraft = {
  type: "text",
  label: "",
  help: "",
  body: "",
  required: false,
  options: [],
  depends_on_question_id: null,
  depends_on_value: null,
  fills: null,
};

/**
 * One form for writing a question and for correcting one.
 *
 * Correcting is the common case, not the rare one: nobody writes the right
 * wording first time, and a lawyer only finds out a question was ambiguous
 * after a client has misread it.
 */
export function QuestionEditor({
  draft: initial,
  earlier,
  saveLabel,
  onSave,
  onCancel,
}: {
  draft: QuestionDraft;
  /** Every other question in the form. Order is sorted out on save. */
  earlier: IntakeQuestion[];
  saveLabel: string;
  onSave: (draft: QuestionDraft) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<QuestionDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof QuestionDraft>(k: K, v: QuestionDraft[K]) =>
    setDraft((d) => ({ ...d, [k]: v }));

  const needsOptions = draft.type === "single_choice" || draft.type === "multi_choice";
  // Every form asks for the identity number, so its question keeps its type,
  // its mark, no condition, and required. Only the wording is the firm's.
  const lockedId = initial.fills === "national_id";
  const parent = earlier.find((q) => q.id === draft.depends_on_question_id) ?? null;

  // Only a question with a known set of answers can be depended on. Depending
  // on free text would mean matching strings a client typed, which fails the
  // first time somebody adds a space.
  //
  // Anywhere in the form, not only above: if the parent turns out to sit
  // below, the list is rearranged on save. Making somebody nudge rows with
  // arrows before they may express a condition is bookkeeping dressed as a
  // rule.
  const canBeParent = earlier.filter(
    (q) => q.type === "yes_no" || q.type === "single_choice" || q.type === "multi_choice",
  );

  // Brackets in a document to sign, and what each will be filled from. Worked
  // out while typing, so a bracket nothing can fill is caught here rather than
  // by a client reading "[חלקה]" in their power of attorney.
  const fields = draft.type === "consent" ? describeFields(draft.body, earlier) : [];

  // Holes drawn for a pen. A template brought over from paper is full of them,
  // and they fill with nothing: the firm's own power of attorney went out with
  // an empty street and an empty city, and nobody could see why.
  const blanks = draft.type === "consent" ? findBlanks(draft.body) : [];

  const parentValues =
    parent?.type === "yes_no" ? ["yes", "no"] : (parent?.options ?? []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSave(draft);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const box =
    "w-full rounded-md border border-rule bg-surface px-3 py-2.5 text-base outline-none " +
    "focus:border-brand focus:ring-2 focus:ring-brand/20";

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-md bg-ground p-3">
      {lockedId && (
        <p className="rounded-md bg-brand/5 px-3 py-2 text-xs text-ink-soft">
          שאלת מספר הזהות היא חובה בכל שאלון, ותמיד מוצגת — כך הלקוח מזוהה בוודאות, ומספר הזהות
          נכנס לכרטיס ולמסמכים לחתימה. אפשר לשנות את הניסוח וההסבר.
        </p>
      )}

      {!lockedId && (
      <div className="flex flex-wrap gap-1.5">
        {(Object.keys(QUESTION_TYPE_LABEL) as QuestionType[]).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => set("type", t)}
            className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
              draft.type === t ? "bg-brand text-white" : "bg-surface text-ink-soft"
            }`}
          >
            {QUESTION_TYPE_LABEL[t]}
          </button>
        ))}
      </div>
      )}

      <Field
        label="השאלה"
        value={draft.label}
        onChange={(e) => set("label", e.target.value)}
        placeholder="לדוגמה: צילום תעודת זהות"
        autoFocus
        required
      />

      <Field
        label="הסבר קצר (לא חובה)"
        value={draft.help}
        onChange={(e) => set("help", e.target.value)}
        placeholder="שורה שמופיעה מתחת לשאלה"
      />

      {draft.type === "consent" && (
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold">נוסח ההצהרה</span>
          {/* Fourteen rows, not five. What goes in here is a power of attorney
              or a fee agreement — text somebody has to read whole while
              editing it, and five rows turns that into scrolling a keyhole. */}
          <textarea
            rows={14}
            value={draft.body}
            onChange={(e) => set("body", e.target.value)}
            placeholder="הטקסט שהלקוח מאשר"
            className={`${box} resize-y font-normal leading-relaxed`}
          />
          <span className="text-xs text-muted">
            שורה ריקה מפרידה בין פסקאות, בדיוק כפי שזה ייראה ללקוח. מה שכתוב בסוגריים מרובעים
            יתמלא לבד — למשל [שם הלקוחות ומספר זהות], [שם העו״ד], [גוש], [חלקה], [dd/mm/yyyy].
          </span>
          {blanks.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-md bg-warning/10 p-2 text-xs">
              <span className="font-semibold">
                {blanks.length === 1
                  ? "יש בנוסח מקום ריק אחד שלא יתמלא:"
                  : `יש בנוסח ${blanks.length} מקומות ריקים שלא יתמלאו:`}
              </span>
              {blanks.map((b) => {
                // Offered only where the fill is beyond doubt. A word lifted
                // out of a sentence can land on a question that merely shares
                // a word with it, and then the document reads the wrong answer
                // with nothing on screen to say so.
                const offer = b.suggestion ? offerFor(b.suggestion, earlier) : { ok: false };
                return (
                  <div key={b.start} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0 text-ink-soft">{b.context}</span>
                    {b.suggestion && offer.ok ? (
                      <button
                        type="button"
                        onClick={() => set("body", fillBlank(draft.body, b, b.suggestion as string))}
                        className="shrink-0 rounded bg-surface px-2 py-1 font-semibold text-brand
                                   underline-offset-2 hover:underline"
                      >
                        הפוך ל[{b.suggestion}]
                      </button>
                    ) : offer.reads ? (
                      <span className="shrink-0 text-ink-soft">
                        ״{b.suggestion}״ היה נמשך מהשאלה ״{offer.reads}״. כתוב בסוגריים מרובעים שם
                        אחר, או הוסף שאלה שנקראת כך.
                      </span>
                    ) : (
                      // The words around it name no field, or they name one
                      // the text already uses.
                      <span className="shrink-0 text-ink-soft">
                        מחק את הקווים וכתוב במקומם בסוגריים מרובעים מה צריך להופיע כאן
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {fields.length > 0 && (
            <ul className="flex flex-col gap-1 rounded-md bg-surface p-2 text-xs">
              {fields.map((f) => {
                const how = fieldExplanation(f.source, f.questionId, earlier);
                return (
                  <li key={f.token} className="flex flex-wrap items-baseline gap-x-1.5">
                    <span className="font-mono font-semibold">[{f.token}]</span>
                    <span className={how.ok ? "text-muted" : "font-semibold text-danger"}>
                      ← {how.text}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </label>
      )}

      {/* Only a short text answer is a detail that can go on a client card. */}
      {draft.type === "text" && !lockedId && (
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold">התשובה היא פרט של הלקוח</span>
          <select
            value={draft.fills ?? ""}
            onChange={(e) => set("fills", (e.target.value || null) as ClientField | null)}
            className={box}
          >
            <option value="">לא</option>
            {(Object.keys(CLIENT_FIELD_LABEL) as ClientField[]).map((f) => {
              const taken = earlier.find((q) => q.fills === f);
              return (
                <option key={f} value={f} disabled={Boolean(taken)}>
                  {CLIENT_FIELD_LABEL[f]}
                  {taken ? ` (כבר מסומן בשאלה ״${taken.label}״)` : ""}
                </option>
              );
            })}
          </select>
          <span className="text-xs text-muted">
            כך המערכת מזהה מי ענה: שאלון שנשלח למי שעוד אינו לקוח פותח לו כרטיס מהשם והטלפון, או
            מוצא את הכרטיס הקיים. וגם ממלא את הפרט הזה במסמכים לחתימה.
          </span>
        </label>
      )}

      {needsOptions && (
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold">אפשרויות</span>
          <textarea
            rows={4}
            value={draft.options.join("\n")}
            // One per line: a comma is legitimate inside an answer option, and
            // asking anyone to escape it invites a bug report.
            onChange={(e) => set("options", e.target.value.split("\n"))}
            placeholder="אפשרות בכל שורה"
            className={`${box} resize-y`}
          />
        </label>
      )}

      {/* Always on screen, even when nothing can be depended on yet. Hidden,
          the feature does not exist as far as anyone is concerned — and the
          person who most needs it is the one editing question three. */}
      {!lockedId && (
      <div className="flex flex-col gap-2 border-t border-rule pt-2">
        {canBeParent.length === 0 ? (
          <div className="flex flex-col gap-1">
            <span className="text-sm font-semibold">הצג רק אם...</span>
            <span className="text-xs text-muted">
              כדי שתהיה שאלה מותנית, צריכה להיות בטופס שאלת{" "}
              <span className="font-semibold">כן/לא</span> או{" "}
              <span className="font-semibold">בחירה</span> שהיא תלויה בה. בשאלון הזה עוד אין
              אחת — הוסף אחת, ואז אפשר יהיה לתלות בה שאלות.
            </span>
          </div>
        ) : (
          <>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-semibold">הצג רק אם...</span>
            <select
              value={draft.depends_on_question_id ?? ""}
              onChange={(e) => {
                set("depends_on_question_id", e.target.value || null);
                set("depends_on_value", null);
              }}
              className={box}
            >
              <option value="">תמיד מוצגת</option>
              {canBeParent.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.label}
                </option>
              ))}
            </select>
          </label>

          {parent && (
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-semibold">נענתה</span>
              <select
                value={draft.depends_on_value ?? ""}
                onChange={(e) => set("depends_on_value", e.target.value || null)}
                className={box}
                required
              >
                <option value="">בחר תשובה</option>
                {parentValues.map((v) => (
                  <option key={v} value={v}>
                    {v === "yes" ? "כן" : v === "no" ? "לא" : v}
                  </option>
                ))}
              </select>
            </label>
          )}
          </>
        )}
      </div>
      )}

      {!lockedId && (
      <label className="flex items-start gap-2 border-t border-rule pt-2 text-sm">
        <input
          type="checkbox"
          checked={draft.required}
          onChange={(e) => set("required", e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-brand,#0e6e6e)]"
        />
        <span className="flex flex-col">
          <span className="font-semibold">חובה</span>
          <span className="text-xs text-muted">
            {draft.depends_on_question_id
              ? "חובה רק כשהשאלה מוצגת. אם התנאי לא מתקיים, אף אחד לא נתקע עליה."
              : "בלעדיה הלקוח לא יוכל לשלוח את הטופס."}
          </span>
        </span>
      </label>
      )}

      {error && <ErrorNote>{error}</ErrorNote>}

      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !draft.label.trim()}>
          {busy ? "שומר..." : saveLabel}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          ביטול
        </Button>
      </div>
    </form>
  );
}

/** What a bracket will be filled with, said the way the firm would check it. */
function fieldExplanation(
  source: FieldSource,
  questionId: string | undefined,
  others: IntakeQuestion[],
): { text: string; ok: boolean } {
  const marked = (f: ClientField) => others.find((q) => q.fills === f);
  const fromAnswer = (f: ClientField, what: string) => {
    const q = marked(f);
    return q
      ? { text: `${what}, מהתשובה ל״${q.label}״`, ok: true }
      : {
          text: `${what} — אין בשאלון שאלה שמסומנת ״${CLIENT_FIELD_LABEL[f]}״, ולכן יישאר ריק`,
          ok: false,
        };
  };
  switch (source) {
    case "date":
      return { text: "תאריך היום שבו הלקוח מאשר", ok: true };
    case "lawyer":
      return { text: "שם עורך הדין ששלח את הקישור, כפי שמופיע בפרופיל שלו", ok: true };
    case "client_name":
      return marked("name")
        ? fromAnswer("name", "שם הלקוח")
        : { text: "שם הלקוח מכרטיס הלקוח", ok: true };
    case "client_name_and_id": {
      const id = marked("national_id");
      return id
        ? { text: `שם הלקוח ומספר הזהות מהתשובה ל״${id.label}״`, ok: true }
        : {
            text: "שם הלקוח יתמלא, אבל אין בשאלון שאלה שמסומנת ״מספר זהות״ — המספר יישאר ריק",
            ok: false,
          };
    }
    case "client_id":
      return fromAnswer("national_id", "מספר הזהות");
    case "phone":
      return fromAnswer("phone", "הטלפון");
    case "email":
      return fromAnswer("email", "האימייל");
    case "answer": {
      const q = others.find((x) => x.id === questionId);
      return { text: `התשובה לשאלה ״${q?.label ?? ""}״`, ok: true };
    }
    default:
      return {
        text: "לא נמצאה שאלה בשם הזה. הוסף לשאלון שאלה שנקראת כך, או שנה את מה שבסוגריים",
        ok: false,
      };
  }
}
