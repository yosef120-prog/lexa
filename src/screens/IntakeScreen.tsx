import { useEffect, useState, type FormEvent } from "react";
import { ACCEPT_ATTRIBUTE } from "@/lib/intake-files";
import {
  describeTrouble,
  isVisible,
  openIntake,
  submitIntake,
  uploadIntakeFile,
  uploadSignature,
  type AnswerPayload,
  type FileStatus,
  type PublicIntake,
  type PublicQuestion,
  type UploadedFile,
} from "@/lib/intake-public";
import { idProblem, israeliId, PASSPORT_PREFIX } from "@/lib/israeli-id";
import { fillTemplate, filledText, type Piece, type TemplateContext } from "@/lib/template-fields";
import { kindFor, tidies, tidy } from "@/lib/tidy";
import { SignaturePad } from "@/components/signature-pad";
import { Button, Card, ErrorNote } from "@/components/ui";

/**
 * What the client sees.
 *
 * The only screen in LEXA shown to somebody who is not a member of a firm, and
 * it is written for the hardest case: a person on a phone, photographing an
 * identity card, who has never seen this software and never will again.
 *
 * So: no account, no password, no jargon, and no chrome. One question after
 * another, and a button.
 */
export function IntakeScreen({ token, onLeave }: { token: string; onLeave: () => void }) {
  const [intake, setIntake] = useState<PublicIntake | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [files, setFiles] = useState<Record<string, UploadedFile[]>>({});
  // Per document question: attached, coming later, or not applicable.
  const [fileStatus, setFileStatus] = useState<Record<string, FileStatus>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  // Named, not counted. "Some documents are missing" asks the client to
  // reconstruct which ones from memory, days later, which is the one thing
  // they cannot do.
  const [stillOwed, setStillOwed] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  // A problem belonging to one question rather than to the form. Kept apart
  // because the two want to be read in different places: a refused file is
  // only meaningful beside the question that asked for it, and putting it at
  // the bottom of a long form names a file the client can no longer find.
  const [fault, setFault] = useState<{ questionId: string; message: string } | null>(null);
  // Identity-number questions answered with a passport instead. Somebody
  // without an Israeli identity card must still be able to send the form.
  const [passport, setPassport] = useState<Record<string, boolean>>({});

  useEffect(() => {
    openIntake(token)
      .then(setIntake)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [token]);

  // After the message is on the page, not before — otherwise the scroll lands
  // where the card used to end and the client still has to hunt for it.
  useEffect(() => {
    if (fault) jumpToQuestion(fault.questionId);
  }, [fault]);

  if (error && !intake) return <Frame><ErrorNote>{error}</ErrorNote></Frame>;
  if (!intake) return <Frame><p className="text-sm text-muted">טוען...</p></Frame>;

  if (!intake.valid) {
    return (
      <Frame>
        <h1 className="text-xl font-bold">{describeTrouble(intake.reason)}</h1>
        {intake.reason === "ALREADY_SUBMITTED" && (
          <p className="text-sm text-ink-soft">אם צריך לשלוח משהו נוסף, פנה למשרד.</p>
        )}
      </Frame>
    );
  }

  if (done) {
    return (
      <Frame>
        <h1 className="text-xl font-bold">קיבלנו, תודה.</h1>
        {/* Truthful about what happens next. Somebody who said "I will send it
            later" has something left to do, and telling them otherwise is how
            it never arrives. */}
        {stillOwed.length === 0 ? (
          <p className="text-sm text-ink-soft">
            התשובות והמסמכים הגיעו ל{intake.org_name}. אין צורך לעשות שום דבר נוסף.
          </p>
        ) : (
          <>
            <p className="text-sm text-ink-soft">מה ששלחת הגיע ל{intake.org_name}.</p>

            {/* Written down for them, because this screen is the last time
                they see the list. Asking somebody to remember which two of
                six documents they still owe is how the two never arrive. */}
            <div className="rounded-md bg-brand/10 p-3 text-start">
              <p className="text-sm font-semibold">נשאר לשלוח:</p>
              <ul className="mt-1 list-inside list-disc text-sm">
                {stillOwed.map((label) => (
                  <li key={label}>{label}</li>
                ))}
              </ul>
            </div>

            <p className="text-sm text-ink-soft">
              כשיהיו אצלך — פתח את אותו קישור. הוא ייפתח ישירות על מה שחסר בלבד, בלי למלא שום דבר
              מחדש.
            </p>
          </>
        )}
      </Frame>
    );
  }

  // Only what is on screen. A question hidden by its condition is not missing,
  // and demanding it would leave somebody staring at a button that never
  // enables with nothing to click.
  const asked = intake.questions.filter((q) => isVisible(q, values));

  // The documents to sign are filled from these as the client types, so the
  // text beside the checkbox is always the text being agreed to.
  const template: TemplateContext = {
    questions: intake.questions,
    answers: values,
    clientName: intake.client_name,
    lawyerName: intake.lawyer_name,
    today: new Date(),
  };
  const documentOf = (q: PublicQuestion) => fillTemplate(q.body ?? "", template);

  const missing = asked.filter((q) => {
    // A mistyped identity number would find nobody, or the wrong somebody, so
    // it holds the form up whether or not the question is required.
    const typed = values[q.id];
    if (q.fills === "national_id" && typeof typed === "string" && typed.trim()) {
      if (passport[q.id] ? typed.trim().length < 4 : !israeliId(typed)) return true;
    }
    if (!q.required) return false;
    // A document is answered either by attaching it or by saying why it is not
    // here. Both are answers; only silence is missing.
    if (q.type === "file") {
      return (files[q.id] ?? []).length === 0 && !fileStatus[q.id];
    }
    if (q.type === "signature") return (files[q.id] ?? []).length === 0;
    // Agreed to a version of the document that has since changed — an answer
    // it quotes was edited — is not agreed to this one.
    if (q.type === "consent") return values[q.id] !== filledText(documentOf(q));
    const v = values[q.id];
    // The firm calls on this number. A few digits typed to get past the field
    // would open a card nobody can reach.
    if (q.fills === "phone" && typeof v === "string" && v.replace(/\D/g, "").length < 9) return true;
    return v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!intake) return;
    setBusy(true);
    setError(null);
    try {
      // Only the questions that were shown. Sending an answer to a hidden one
      // would record something the client never saw.
      const payload: AnswerPayload[] = asked.map((q) => {
        const v = values[q.id];
        switch (q.type) {
          case "number":
            return { question_id: q.id, number: v === undefined || v === "" ? null : Number(v) };
          case "date":
            return { question_id: q.id, date: (v as string) || null };
          case "multi_choice":
            return { question_id: q.id, json: (v as string[]) ?? [] };
          case "file": {
            const attached = files[q.id] ?? [];
            return {
              question_id: q.id,
              json: attached,
              status: attached.length > 0 ? "provided" : (fileStatus[q.id] ?? "later"),
            };
          }
          case "signature":
            return { question_id: q.id, json: files[q.id] ?? [] };
          case "consent":
            // Recorded as the text they agreed to, not as "true". A year from
            // now the wording may have changed, and the question is what this
            // client accepted.
            // And with its brackets filled: what the client read was their
            // own name and parcel, so that is what they accepted.
            return {
              question_id: q.id,
              text: v === filledText(documentOf(q)) ? (v as string) : null,
            };
          default: {
            // A last pass over what was typed, for the field somebody left by
            // pressing the button rather than by moving off it.
            const text =
              typeof v === "string" && tidies(q.type, q.fills) ? tidy(v, kindFor(q.fills)) : ((v as string) ?? null);
            // Said on the card, so nobody later reads a passport number as a
            // mistyped identity number.
            if (q.fills === "national_id" && passport[q.id] && text && text.trim()) {
              return { question_id: q.id, text: PASSPORT_PREFIX + text.trim() };
            }
            return { question_id: q.id, text: text ?? null };
          }
        }
      });
      await submitIntake(token, payload);

      // The same rule the database uses to keep the form open, so the screen
      // cannot promise it is finished while the token says otherwise.
      const owed = new Set(
        payload.filter((a) => a.status === "later").map((a) => a.question_id),
      );
      setStillOwed(asked.filter((q) => owed.has(q.id)).map((q) => q.label));
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-lg p-4 pb-28 sm:p-6">
      <div className="mb-5">
        <span className="text-sm font-bold tracking-tight text-brand">LEXA</span>
        <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight">{intake.form_name}</h1>
        <p className="mt-1 text-sm text-ink-soft">
          {/* Sent before there was a client, there is no name yet — the answers
              below are where it comes from. */}
          {intake.client_name ? `${intake.client_name} · ${intake.org_name}` : intake.org_name}
        </p>
        {intake.is_return ? (
          // Somebody who came back holding one piece of paper should be told
          // immediately that this is short, not made to scroll for it.
          <p className="mt-3 rounded-md bg-brand/10 p-3 text-sm">
            נשאר רק להשלים את המסמכים שלא היו לך קודם. כל השאר כבר התקבל.
          </p>
        ) : (
          intake.intro && <p className="mt-3 text-sm">{intake.intro}</p>
        )}
      </div>

      <form onSubmit={submit} className="flex flex-col gap-4">
        {asked.map((q) => {
          // Anything the client does to this question is an attempt to fix
          // whatever was wrong with it, so the complaint goes.
          const clear = () => setFault((f) => (f?.questionId === q.id ? null : f));
          return (
            <Card key={q.id} id={cardId(q.id)}>
              <Question
                question={q}
                value={values[q.id]}
                files={files[q.id] ?? []}
                fileStatus={fileStatus[q.id]}
                token={token}
                document={q.type === "consent" ? documentOf(q) : null}
                pendingIn={(questionId) => {
                  // A field waits on a question only while the client can see
                  // it; one hidden by its condition will never be answered.
                  const target = asked.find((x) => x.id === questionId);
                  if (!target) return null;
                  const v = values[questionId];
                  const empty =
                    v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
                  return empty ? target : null;
                }}
                onJump={jumpToQuestion}
                passport={Boolean(passport[q.id])}
                onPassport={(on) => {
                  setPassport((s) => ({ ...s, [q.id]: on }));
                  setValues((s) => ({ ...s, [q.id]: "" }));
                }}
                onValue={(v) => setValues((s) => ({ ...s, [q.id]: v }))}
                onFiles={(f) => {
                  clear();
                  setFiles((s) => ({ ...s, [q.id]: f }));
                  // Attaching something answers the question; the excuse goes.
                  if (f.length > 0) setFileStatus((s) => ({ ...s, [q.id]: "provided" }));
                }}
                onFileStatus={(st) => {
                  clear();
                  setFileStatus((s) => ({ ...s, [q.id]: st }));
                  if (st !== "provided") setFiles((s) => ({ ...s, [q.id]: [] }));
                }}
                onError={(message) => setFault({ questionId: q.id, message })}
              />

              {/* Here, and only here. The client is looking at the question
                  they just answered wrongly. */}
              {fault?.questionId === q.id && (
                <div className="mt-3">
                  <ErrorNote>{fault.message}</ErrorNote>
                </div>
              )}
            </Card>
          );
        })}

        {error && <ErrorNote>{error}</ErrorNote>}

        <Button type="submit" disabled={busy || missing.length > 0}>
          {busy ? "שולח..." : "שלח למשרד"}
        </Button>

        {missing.length > 0 && (
          <p className="text-center text-xs text-muted">
            {/* Names that go somewhere. A list of what is missing, at the
                bottom of a form long enough to need one, is otherwise a
                riddle rather than help. */}
            נשאר למלא:{" "}
            {missing.map((q, i) => (
              <span key={q.id}>
                {i > 0 && ", "}
                <button
                  type="button"
                  onClick={() => jumpToQuestion(q.id)}
                  className="underline underline-offset-2 hover:text-ink-soft"
                >
                  {q.label}
                </button>
              </span>
            ))}
          </p>
        )}

        {/* Said once, at the bottom, where somebody is about to send documents
            about themselves to a firm. */}
        <p className="text-center text-xs text-muted">
          המידע נשלח ישירות ל{intake.org_name} ואינו נגלה לאף אחד אחר.
        </p>

        <button
          type="button"
          onClick={onLeave}
          className="self-center text-xs text-muted underline underline-offset-2"
        >
          לא עכשיו
        </button>
      </form>
    </div>
  );
}

const cardId = (questionId: string) => `intake-q-${questionId}`;

/**
 * Puts a question on screen.
 *
 * `center` rather than `start`: a question near the bottom of the form cannot
 * be scrolled to the top of the window, and landing at the top of the card
 * hides an error that sits underneath it.
 */
function jumpToQuestion(questionId: string) {
  const el = document.getElementById(cardId(questionId));
  if (!el) return;

  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "center" });
  if (still) return;

  // A smooth scroll is an animation, and a browser that declines to run one
  // leaves the client exactly where they were — which is the failure this
  // whole function exists to prevent, arriving silently. So the arrival is
  // checked rather than assumed, and an unmoved page is moved outright.
  window.setTimeout(() => {
    const box = el.getBoundingClientRect();
    const offScreen = box.bottom < 0 || box.top > window.innerHeight;
    if (offScreen) el.scrollIntoView({ behavior: "auto", block: "center" });
  }, 600);
}

function Question({
  question: q,
  value,
  files,
  fileStatus,
  token,
  document,
  pendingIn,
  onJump,
  passport,
  onPassport,
  onValue,
  onFiles,
  onFileStatus,
  onError,
}: {
  question: PublicQuestion;
  value: unknown;
  files: UploadedFile[];
  fileStatus: FileStatus | undefined;
  token: string;
  /** A consent question's text with its brackets filled in so far. */
  document: Piece[] | null;
  /** The visible, unanswered question a field is still waiting on, if any. */
  pendingIn: (questionId: string) => PublicQuestion | null;
  onJump: (questionId: string) => void;
  /** An identity-number question answered with a passport number instead. */
  passport: boolean;
  onPassport: (on: boolean) => void;
  onValue: (v: unknown) => void;
  onFiles: (f: UploadedFile[]) => void;
  onFileStatus: (s: FileStatus) => void;
  onError: (e: string) => void;
}) {
  const [uploading, setUploading] = useState(false);
  // Whether the client has left the field, so a short number is judged only
  // once they have stopped typing it.
  const [left, setLeft] = useState(false);

  const label = (
    <div className="mb-2">
      <span className="text-sm font-semibold">
        {q.label}
        {q.required && <span className="text-danger"> *</span>}
      </span>
      {q.help && <p className="text-xs text-muted">{q.help}</p>}
    </div>
  );

  const box =
    "w-full rounded-md border border-rule bg-surface px-3 py-2.5 text-base outline-none " +
    "focus:border-brand focus:ring-2 focus:ring-brand/20";

  switch (q.type) {
    case "long_text":
      return (
        <div>
          {label}
          <textarea
            rows={4}
            value={(value as string) ?? ""}
            onChange={(e) => onValue(e.target.value)}
            className={`${box} resize-y`}
          />
        </div>
      );

    case "number":
      return (
        <div>
          {label}
          <input
            type="number"
            inputMode="decimal"
            value={(value as string) ?? ""}
            onChange={(e) => onValue(e.target.value)}
            className={box}
          />
        </div>
      );

    case "date":
      return (
        <div>
          {label}
          <input
            type="date"
            value={(value as string) ?? ""}
            onChange={(e) => onValue(e.target.value)}
            className={box}
          />
        </div>
      );

    case "yes_no":
      return (
        <div>
          {label}
          <div className="flex gap-2">
            {(["yes", "no"] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => onValue(v)}
                className={`min-h-11 flex-1 rounded-md px-3 py-2.5 text-sm font-semibold ${
                  value === v ? "bg-brand text-white" : "bg-ground text-ink-soft"
                }`}
              >
                {v === "yes" ? "כן" : "לא"}
              </button>
            ))}
          </div>
        </div>
      );

    case "single_choice":
      return (
        <div>
          {label}
          <div className="flex flex-col gap-1.5">
            {(q.options ?? []).map((o) => (
              <button
                key={o}
                type="button"
                onClick={() => onValue(o)}
                className={`min-h-11 rounded-md px-3 py-2.5 text-start text-sm font-semibold ${
                  value === o ? "bg-brand text-white" : "bg-ground text-ink-soft"
                }`}
              >
                {o}
              </button>
            ))}
          </div>
        </div>
      );

    case "multi_choice": {
      const chosen = (value as string[]) ?? [];
      return (
        <div>
          {label}
          <div className="flex flex-col gap-1.5">
            {(q.options ?? []).map((o) => {
              const on = chosen.includes(o);
              return (
                <button
                  key={o}
                  type="button"
                  onClick={() => onValue(on ? chosen.filter((c) => c !== o) : [...chosen, o])}
                  className={`min-h-11 rounded-md px-3 py-2.5 text-start text-sm font-semibold ${
                    on ? "bg-brand text-white" : "bg-ground text-ink-soft"
                  }`}
                >
                  {o}
                </button>
              );
            })}
          </div>
        </div>
      );
    }

    case "signature":
      return (
        <div>
          {label}
          <SignaturePad
            onChange={async (png) => {
              if (!png) {
                onFiles([]);
                return;
              }
              setUploading(true);
              try {
                onFiles([await uploadSignature(token, png)]);
              } catch (err) {
                onError(err instanceof Error ? err.message : String(err));
              } finally {
                setUploading(false);
              }
            }}
          />
          {/* Said where the signature is made, not in a footer. The person
              signing should know what is being kept alongside it. */}
          <p className="mt-1 text-xs text-muted">
            {uploading
              ? "שומר את החתימה..."
              : "החתימה נשמרת יחד עם התאריך, השעה וכתובת ה‑IP שממנה נשלח הטופס."}
          </p>
        </div>
      );

    case "consent": {
      const pieces = document ?? [];
      const text = filledText(pieces);
      // Fields the client can still fill further up the form. Agreeing before
      // they are filled would be signing a document with holes in it, so the
      // box waits — and says exactly which answers it is waiting for.
      const waiting = new Map<string, PublicQuestion>();
      for (const p of pieces) {
        if (p.kind !== "field" || !p.questionId) continue;
        const target = pendingIn(p.questionId);
        if (target) waiting.set(target.id, target);
      }
      const agreed = value === text;
      const stale = typeof value === "string" && !agreed;
      return (
        <div>
          {/* The declaration itself, not a link to it. Somebody agreeing to
              something has to be able to read it without leaving the page. */}
          <p className="mb-2 whitespace-pre-wrap rounded-md bg-ground p-3 text-sm leading-relaxed">
            {pieces.map((p, i) =>
              p.kind === "text" ? (
                <span key={i}>{p.text}</span>
              ) : p.value !== null ? (
                // Marked, so the client can check their own details at a glance.
                <strong key={i} className="rounded bg-brand/10 px-1 font-semibold text-ink">
                  {p.value}
                </strong>
              ) : (
                <span key={i} className="rounded border border-dashed border-rule px-1 text-muted">
                  [{p.token}]
                </span>
              ),
            )}
          </p>

          {waiting.size > 0 && (
            <p className="mb-2 text-xs text-muted">
              המסמך יושלם מהתשובות שלך. לפני האישור, ענה על:{" "}
              {[...waiting.values()].map((t, i) => (
                <span key={t.id}>
                  {i > 0 && ", "}
                  <button
                    type="button"
                    onClick={() => onJump(t.id)}
                    className="underline underline-offset-2 hover:text-ink-soft"
                  >
                    {t.label}
                  </button>
                </span>
              ))}
            </p>
          )}
          {stale && (
            <p className="mb-2 text-xs text-danger">
              הפרטים במסמך השתנו מאז שאישרת. קרא שוב ואשר את הנוסח המעודכן.
            </p>
          )}

          <label className="flex items-start gap-2.5 text-sm font-semibold">
            <input
              type="checkbox"
              checked={agreed}
              disabled={waiting.size > 0}
              // Kept as the exact wording on screen, so a later change to an
              // answer the document quotes un-ticks it.
              onChange={(e) => onValue(e.target.checked ? text : null)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-brand,#0e6e6e)]"
            />
            <span>
              {q.label}
              {q.required && <span className="text-danger"> *</span>}
            </span>
          </label>
        </div>
      );
    }

    case "file":
      return (
        <div>
          {label}
          <ul className="mb-2 flex flex-col gap-1">
            {files.map((f) => (
              <li key={f.path} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{f.filename}</span>
                <button
                  type="button"
                  onClick={() => onFiles(files.filter((x) => x.path !== f.path))}
                  className="shrink-0 text-xs text-danger underline underline-offset-2"
                >
                  הסר
                </button>
              </li>
            ))}
          </ul>

          {fileStatus === "later" || fileStatus === "not_applicable" ? (
            <div className="flex items-center justify-between gap-2 rounded-md bg-ground px-3 py-2.5">
              <span className="text-sm">
                {fileStatus === "later" ? "תשלח את המסמך בהמשך" : "לא רלוונטי עבורך"}
              </span>
              <button
                type="button"
                onClick={() => onFileStatus("provided")}
                className="shrink-0 text-xs font-semibold text-brand underline underline-offset-2"
              >
                שנה
              </button>
            </div>
          ) : (
            <>
              {/* Uploaded as they are chosen rather than held until submit:
                  somebody photographing three documents should not lose the
                  first two because the third failed. */}
              <label
                className={`block cursor-pointer rounded-md border border-dashed border-rule-strong
                            px-3 py-4 text-center text-sm font-semibold ${
                              uploading ? "text-muted" : "text-brand"
                            }`}
              >
                {uploading ? "מעלה..." : files.length > 0 ? "הוסף עוד קובץ" : "בחר קובץ או צלם"}
                <input
                  type="file"
                  className="hidden"
                  // A hint the picker honours, not a check: a phone offering
                  // the camera will now open it on photo rather than video,
                  // which is where the wrong file came from in the first
                  // place. What actually decides is the bucket.
                  accept={ACCEPT_ATTRIBUTE}
                  disabled={uploading}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    setUploading(true);
                    try {
                      onFiles([...files, await uploadIntakeFile(token, file)]);
                    } catch (err) {
                      onError(err instanceof Error ? err.message : String(err));
                    } finally {
                      setUploading(false);
                    }
                  }}
                />
              </label>

              {/* The two honest answers besides the document itself. Without
                  them the only way past a document you do not have is to
                  abandon the form, and then the firm chases you anyway. */}
              {files.length === 0 && (
                /* A thumb needs 44px and 8px of clear air. These two are
                   pressed more than anything else on the form — they are what
                   somebody taps six times on the way through — and they were
                   28px tall and 6px apart. */
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onFileStatus("later")}
                    className="inline-flex min-h-11 items-center rounded-md bg-ground px-3 text-sm
                               font-semibold text-ink-soft hover:bg-rule/60"
                  >
                    אין לי כרגע — אשלח בהמשך
                  </button>
                  <button
                    type="button"
                    onClick={() => onFileStatus("not_applicable")}
                    className="inline-flex min-h-11 items-center rounded-md bg-ground px-3 text-sm
                               font-semibold text-ink-soft hover:bg-rule/60"
                  >
                    לא רלוונטי עבורי
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      );

    default: {
      const idError =
        q.fills === "national_id" && !passport ? idProblem((value as string) ?? "", left) : null;
      return (
        <div>
          {label}
          {q.fills === "national_id" && passport && (
            <p className="mb-1.5 text-xs text-muted">מספר הדרכון, כפי שמופיע בדרכון.</p>
          )}
          <input
            // The right keyboard on a phone: digits for a number to call or an
            // identity number, the @ key for an address.
            type={q.fills === "phone" ? "tel" : q.fills === "email" ? "email" : "text"}
            inputMode={q.fills === "national_id" && !passport ? "numeric" : undefined}
            autoComplete={
              q.fills === "name"
                ? "name"
                : q.fills === "phone"
                  ? "tel"
                  : q.fills === "email"
                    ? "email"
                    : undefined
            }
            dir={
              q.fills === "phone" || q.fills === "email" || q.fills === "national_id"
                ? "ltr"
                : undefined
            }
            value={(value as string) ?? ""}
            onChange={(e) => onValue(e.target.value)}
            // Tidied the moment the field is left, not at the end: the
            // document below quotes this answer, and what the client reads
            // there and agrees to has to be the tidied version.
            onBlur={() => {
              setLeft(true);
              if (typeof value !== "string" || !tidies(q.type, q.fills)) return;
              const clean = tidy(value, kindFor(q.fills));
              if (clean !== value) onValue(clean);
            }}
            aria-invalid={idError ? true : undefined}
            className={`${box} ${idError ? "border-danger" : ""}`}
          />
          {idError && <p className="mt-1 text-xs font-semibold text-danger">{idError}</p>}

          {/* Somebody without an Israeli identity card is not stuck: they give
              a passport number, and the firm finds them by phone and name. */}
          {q.fills === "national_id" && (
            <button
              type="button"
              onClick={() => {
                setLeft(false);
                onPassport(!passport);
              }}
              className="mt-1.5 text-xs text-ink-soft underline underline-offset-2"
            >
              {passport ? "יש לי תעודת זהות ישראלית" : "אין לי תעודת זהות ישראלית"}
            </button>
          )}
        </div>
      );
    }
  }
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <Card className="flex w-full max-w-sm flex-col gap-3 text-center">
        <span className="text-sm font-bold tracking-tight text-brand">LEXA</span>
        {children}
      </Card>
    </div>
  );
}
