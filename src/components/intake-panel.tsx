import { useCallback, useEffect, useRef, useState } from "react";
import {
  answerText,
  clearIdMismatch,
  INTAKE_STATUS_LABEL,
  intakeLink,
  listAnswers,
  listForms,
  listQuestions,
  revokeIntake,
  sendIntake,
  type ClientIntake,
  type IntakeAnswer,
  type IntakeForm,
  type IntakeQuestion,
} from "@/lib/intake";
import { useAuth } from "@/lib/auth";
import { intakeMessage, toWhatsAppNumber, whatsAppLink } from "@/lib/whatsapp";
import { getConnection, sendWhatsApp } from "@/lib/whatsapp-gateway";
import { SignedDocument } from "@/components/signed-document";
import { Button, Card, ErrorNote } from "@/components/ui";

const STATUS_LOOK: Record<ClientIntake["status"], string> = {
  sent: "bg-ground text-ink-soft",
  opened: "bg-warning/15 text-warning",
  // Partial is the state that needs a nudge, so it wears the warning colour
  // rather than the calm one: something is outstanding and somebody has to
  // either wait or ask.
  partial: "bg-warning/15 text-warning",
  submitted: "bg-brand/15 text-brand",
  revoked: "bg-danger/10 text-danger line-through",
};

/**
 * Asking a client for what you need, and seeing what came back.
 *
 * The brief calls chasing clients for documents the most annoying part of the
 * day. This is the answer to that: one link, no account, and what arrives lands
 * on the card by itself.
 */
export function IntakePanel({
  orgId,
  clientId,
  clientName,
  clientPhone,
  intakes,
  onChanged,
  onEditForms,
}: {
  orgId: string;
  clientId: string;
  clientName: string;
  clientPhone: string | null;
  intakes: ClientIntake[];
  onChanged: () => void;
  /** Opens the questionnaires screen, where the questions are written. */
  onEditForms: () => void;
}) {
  const { membership } = useAuth();
  // Null while they are still coming. Starting at the empty array made the
  // card say "עוד לא הוגדר שאלון" for as long as the request took, next to a
  // button offering to define one -- so the honest answer to a slow line was
  // to build a second copy of a questionnaire the firm already had.
  const [forms, setForms] = useState<IntakeForm[] | null>(null);
  const [connected, setConnected] = useState(false);
  const [sending, setSending] = useState(false);
  const [freshLink, setFreshLink] = useState<{
    url: string;
    reused: boolean;
    formName: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listForms()
      .then(setForms)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    // Only an owner can see this row, so a lawyer or secretary always gets the
    // link-opening button — which still works.
    getConnection()
      .then((c) => setConnected(Boolean(c)))
      .catch(() => setConnected(false));
  }, []);

  async function send(formId: string) {
    setSending(true);
    setError(null);
    try {
      const { intake, reused } = await sendIntake(orgId, clientId, formId);
      const form = (forms ?? []).find((f) => f.id === formId);
      // Shown immediately, because the link is the product of the click and
      // making someone hunt for it afterwards is how it does not get sent.
      setFreshLink({
        url: intakeLink(intake.token),
        reused,
        formName: form?.name ?? "שאלון",
      });
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }

  return (
    <Card className="flex flex-col gap-3">
      <div className="-mx-6 -mt-6 mb-1 flex items-center justify-between gap-3 border-b border-rule/70 px-6 pb-3 pt-5">
        <h2 className="font-display text-lg font-semibold">שאלונים</h2>
        <span className="text-xs text-muted">{intakes.length}</span>
      </div>

      {error && <ErrorNote>{error}</ErrorNote>}

      {freshLink && (
        <div className="flex flex-col gap-2 rounded-md bg-brand/5 p-3">
          <p className="text-sm font-semibold">
            {freshLink.reused ? "כבר יש קישור פעיל ללקוח הזה" : "הקישור מוכן"}
          </p>
          <p className="text-xs text-ink-soft">
            {freshLink.reused
              ? "זה אותו קישור, לא חדש. שליחת שניים הייתה מפצלת את התשובות בין שניהם."
              : "הלקוח לא צריך חשבון או סיסמה — רק ללחוץ, למלא ולצרף."}
          </p>

          {/* The whole point: from here to the client's phone in one tap,
              rather than copy, switch app, find contact, paste. */}
          {connected && toWhatsAppNumber(clientPhone) ? (
            <DirectSend
              orgId={orgId}
              to={clientPhone ?? ""}
              message={intakeMessage({
                clientName,
                firmName: membership?.org_name ?? "",
                formName: freshLink.formName,
                link: freshLink.url,
              })}
            />
          ) : (
          <a
            href={whatsAppLink(
              toWhatsAppNumber(clientPhone),
              intakeMessage({
                clientName,
                firmName: membership?.org_name ?? "",
                formName: freshLink.formName,
                link: freshLink.url,
              }),
            )}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2 rounded-md bg-[#25D366]
                       px-4 py-2.5 text-sm font-semibold text-white hover:brightness-95"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true">
              <path d="M17.5 14.4c-.3-.2-1.7-.9-2-1-.3-.1-.5-.2-.7.1-.2.3-.7 1-.9 1.2-.2.2-.3.2-.6.1-.3-.2-1.2-.5-2.3-1.4-.9-.8-1.4-1.7-1.6-2-.2-.3 0-.5.1-.6l.5-.5c.1-.2.2-.3.3-.5 0-.2 0-.4 0-.5 0-.2-.7-1.6-.9-2.2-.2-.6-.5-.5-.7-.5h-.6c-.2 0-.5.1-.8.4-.3.3-1 1-1 2.4s1 2.8 1.2 3c.2.2 2 3.1 5 4.3.7.3 1.2.5 1.6.6.7.2 1.3.2 1.8.1.5-.1 1.7-.7 1.9-1.4.2-.7.2-1.3.2-1.4-.1-.1-.3-.2-.5-.3z" />
              <path d="M12 2a10 10 0 0 0-8.6 15L2 22l5.2-1.4A10 10 0 1 0 12 2zm0 18.2c-1.6 0-3.1-.4-4.4-1.2l-.3-.2-3.1.8.8-3-.2-.3A8.2 8.2 0 1 1 12 20.2z" />
            </svg>
            שלח בוואטסאפ
          </a>
          )}

          {!toWhatsAppNumber(clientPhone) && (
            // Said plainly: WhatsApp will still open, it just will not know
            // who to. Better than a button that silently does half its job.
            <p className="text-xs text-muted">
              אין מספר טלפון תקין בכרטיס, אז וואטסאפ ייפתח עם ההודעה מוכנה ויבקש לבחור נמען.
            </p>
          )}

          <CopyLink link={freshLink.url} />
          <button
            type="button"
            onClick={() => setFreshLink(null)}
            className="self-start text-xs text-brand underline underline-offset-2"
          >
            סגור
          </button>
        </div>
      )}

      {forms === null ? (
        <p className="text-sm text-muted">טוען...</p>
      ) : forms.length === 0 ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-ink-soft">עוד לא הוגדר שאלון.</p>
          <Button onClick={onEditForms}>הגדר שאלון</Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {/* Always here, whether or not a link was just made. A firm sending
              one questionnaire usually has a second in mind. */}
          <div className="flex flex-wrap gap-1.5">
            {/* The first questionnaire a firm defined is the one it sends
                most; the rest are there and do not need to shout as loudly. */}
            {forms.map((f, i) => (
              <Button
                key={f.id}
                variant={i === 0 ? "primary" : "secondary"}
                onClick={() => send(f.id)}
                disabled={sending}
              >
                {sending ? "יוצר..." : `שלח: ${f.name}`}
              </Button>
            ))}
          </div>
          <button
            type="button"
            onClick={onEditForms}
            className="self-start text-xs text-ink-soft underline underline-offset-2 hover:text-ink"
          >
            ערוך שאלונים, או צור חדש
          </button>
        </div>
      )}

      {intakes.length > 0 && (
        <ul className="flex flex-col divide-y divide-rule border-t border-rule">
          {intakes.map((i) => (
            <IntakeRow
              key={i.id}
              intake={i}
              clientName={clientName}
              firmName={membership?.org_name ?? ""}
              onChanged={onChanged}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}

/**
 * Sending through the firm's connected number, with no app switch.
 *
 * Kept beside the link-opening button rather than replacing it everywhere: a
 * firm without a connection, or a client without a usable number, still gets
 * the version that always works.
 */
function DirectSend({ orgId, to, message }: { orgId: string; to: string; message: string }) {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        disabled={state !== "idle"}
        onClick={async () => {
          setState("sending");
          setError(null);
          try {
            await sendWhatsApp({ orgId, to, message });
            setState("sent");
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setState("idle");
          }
        }}
        className="inline-flex items-center justify-center gap-2 rounded-md bg-[#25D366]
                   px-4 py-2.5 text-sm font-semibold text-white hover:brightness-95
                   disabled:opacity-70"
      >
        {state === "sending" ? "שולח..." : state === "sent" ? "נשלח ללקוח ✓" : "שלח בוואטסאפ"}
      </button>
      {state === "sent" && (
        <span className="text-xs text-muted">ההודעה יצאה מהמספר של המשרד.</span>
      )}

      {error && (
        <>
          <ErrorNote>{error}</ErrorNote>
          {/* The way that always works, offered exactly when the other one
              stopped. A gateway that is down must not take the client's link
              down with it — the message still has to reach them today. */}
          <a
            href={whatsAppLink(toWhatsAppNumber(to), message)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center rounded-md border border-rule
                       px-4 py-2.5 text-sm font-semibold text-ink-soft hover:bg-ground"
          >
            פתח וואטסאפ ושלח ידנית
          </a>
        </>
      )}
    </div>
  );
}

function IntakeRow({
  intake,
  clientName,
  firmName,
  onChanged,
}: {
  intake: ClientIntake;
  clientName: string;
  firmName: string;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  // The document somebody asked to read, kept by question so the dialog
  // can name it.
  const [reading, setReading] = useState<IntakeQuestion | null>(null);
  const [questions, setQuestions] = useState<IntakeQuestion[] | null>(null);
  const [answers, setAnswers] = useState<IntakeAnswer[]>([]);
  const [showLink, setShowLink] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const live =
    intake.status === "sent" || intake.status === "opened" || intake.status === "partial";
  const daysLeft = Math.ceil((new Date(intake.expires_at).getTime() - Date.now()) / 86_400_000);

  const load = useCallback(async () => {
    if (!intake.form) return;
    try {
      const [qs, as] = await Promise.all([listQuestions(intake.form.id), listAnswers(intake.id)]);
      setQuestions(qs);
      setAnswers(as);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [intake]);

  // A questionnaire waiting on documents says which ones without being asked.
  // The badge alone tells the firm there is a problem and nothing about it,
  // and the answer was one press away behind a control nobody knew was there.
  const asked = useRef(false);
  useEffect(() => {
    if (intake.status !== "partial" || asked.current) return;
    asked.current = true;
    void load();
  }, [intake.status, load]);

  const outstanding = (questions ?? [])
    .filter((q) => answers.find((a) => a.question_id === q.id)?.status === "later")
    .map((q) => q.label);

  // The graphic signature this questionnaire collected, if it asked for one.
  // Shown beside the wording it was given for: a document and the signature
  // on it are one record, and they were two unrelated rows on the card.
  const signatureFile = (() => {
    for (const q of questions ?? []) {
      if (q.type !== "signature") continue;
      const files = answers.find((a) => a.question_id === q.id)?.value_json;
      if (!Array.isArray(files) || files.length === 0) continue;
      const first = files[0] as { path?: string; filename?: string };
      if (first?.path) return { path: first.path, filename: first.filename ?? "חתימה" };
    }
    return null;
  })();

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next && questions === null) await load();
  }

  async function settleMismatch() {
    setBusy(true);
    setError(null);
    try {
      await clearIdMismatch(intake.id);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    setBusy(true);
    setError(null);
    try {
      await revokeIntake(intake.id);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-col gap-2 py-2.5">
      {/* The name gets the line. Badge, name, toggle and two actions all on
          one row left a phone showing "שאלון..." — the questionnaire's name,
          which is the one thing identifying the row, was the part that got
          cut. The controls moved below it. */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-baseline gap-2">
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 text-xs font-semibold ${STATUS_LOOK[intake.status]}`}
            >
              {INTAKE_STATUS_LABEL[intake.status]}
            </span>
            <span className="text-sm font-semibold">{intake.form?.name ?? "שאלון"}</span>
          </span>
        </div>

        <div className="flex shrink-0 gap-1">
          {live && (
            <>
              <button
                type="button"
                onClick={() => setShowLink((s) => !s)}
                className="rounded px-2 py-1 text-xs font-semibold text-brand hover:bg-brand/10"
              >
                {showLink ? "הסתר" : "קישור"}
              </button>
              <button
                type="button"
                onClick={revoke}
                disabled={busy}
                className="rounded px-2 py-1 text-xs font-semibold text-muted
                           hover:bg-danger/10 hover:text-danger disabled:opacity-50"
              >
                בטל
              </button>
            </>
          )}
        </div>
      </div>

      {/* The two dates worth seeing at a glance: whether they looked, and how
          long the link has left. Silence after opening means something
          different from silence before it. */}
      <span className="text-xs text-muted">
        נשלח {new Date(intake.created_at).toLocaleDateString("he-IL")}
        {intake.opened_at && ` · נפתח ${new Date(intake.opened_at).toLocaleDateString("he-IL")}`}
        {intake.submitted_at && ` · הוגש ${new Date(intake.submitted_at).toLocaleDateString("he-IL")}`}
        {live && ` · ${daysLeft > 0 ? `תקף עוד ${daysLeft} ימים` : "פג"}`}
      </span>

      {/* Said on the card itself, because this is where somebody opens the
          answers and starts acting on them. */}
      {intake.id_mismatch && (
        <div className="rounded-md bg-danger/10 p-2.5 text-xs text-danger">
          <p className="font-semibold">מספר הזהות שנמסר בשאלון אינו המספר שבכרטיס.</p>
          <p className="mt-0.5">
            נמסר <span className="font-semibold" dir="ltr">{intake.id_mismatch}</span>. הכרטיס לא
            שונה — בדוק מול תעודת הזהות ותקן את מה שצריך.
          </p>
          <button
            type="button"
            onClick={settleMismatch}
            disabled={busy}
            className="mt-1.5 flex min-h-11 items-center font-semibold underline
                       underline-offset-2 disabled:opacity-50"
          >
            בדקתי — הסר את ההערה
          </button>
        </div>
      )}

      {/* The whole reason the badge says "חסרים מסמכים". Shown without being
          asked, because a firm reading that badge is already asking which — and
          chasing a document means saying its name down a phone. */}
      {intake.status === "partial" && outstanding.length > 0 && (
        <div className="rounded-md bg-warning/10 p-2.5">
          <p className="text-xs font-semibold text-ink-soft">
            {outstanding.length === 1 ? "מסמך שהלקוח עוד לא שלח:" : "מסמכים שהלקוח עוד לא שלח:"}
          </p>
          <ul className="mt-1 flex flex-col gap-0.5">
            {outstanding.map((label) => (
              <li key={label} className="text-sm">
                <span aria-hidden className="text-warning">
                  •{" "}
                </span>
                {label}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Its own line and its own width, so it survives a phone. */}
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="self-start rounded px-1 py-0.5 text-xs font-semibold text-brand hover:bg-brand/10"
      >
        <span aria-hidden className="inline-block pl-1">
          {open ? "▾" : "◂"}
        </span>
        {open ? "הסתר תשובות" : "הצג תשובות"}
      </button>

      {showLink && <CopyLink link={intakeLink(intake.token)} />}
      {error && <ErrorNote>{error}</ErrorNote>}

      {open && (
        <div className="rounded-md bg-ground p-3 text-sm">
          {questions === null ? (
            <span className="text-muted">טוען...</span>
          ) : intake.status === "partial" ? (
            // Said apart from the other two, because it is a different fact. A
            // partial questionnaire has real answers in it; calling it "not
            // submitted yet" would send the firm away from a card it can
            // already act on.
            <span className="text-ink-soft">
              הלקוח ענה ושלח. חסרים עוד מסמכים שסימן שישלח בהמשך — אלה התשובות שהתקבלו:
            </span>
          ) : intake.status !== "submitted" ? (
            <span className="text-ink-soft">עוד לא הוגש. אלה השאלות שנשלחו:</span>
          ) : null}

          <dl className="mt-1 flex flex-col gap-2">
            {(questions ?? []).map((q) => {
              const answer = answers.find((a) => a.question_id === q.id);
              // A document the client agreed to is the one answer here worth
              // opening: what they accepted is the whole wording, filled in
              // with their own details, and "אושר" is not it.
              const signed = q.type === "consent" && !!answer?.value_text;
              return (
                <div key={q.id} className="flex flex-col">
                  <dt className="text-xs text-muted">{q.label}</dt>
                  <dd className="font-semibold">
                    {signed ? (
                      <button
                        type="button"
                        onClick={() => setReading(q)}
                        className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-brand/35
                                   bg-brand/5 px-2.5 text-sm font-semibold text-brand hover:bg-brand/10"
                      >
                        אושר
                        <span className="font-normal">— הצג את הנוסח שנחתם</span>
                      </button>
                    ) : (
                      answerText(q, answer)
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>

          {/* True the moment the first file arrives, which is before the form
              is finished. Withholding it until then hid the documents a
              partial questionnaire had already delivered. */}
          {(intake.status === "submitted" || intake.status === "partial") && (
            <p className="mt-2 border-t border-rule pt-2 text-xs text-muted">
              הקבצים שצורפו נמצאים ברשימת מסמכי הלקוח.
            </p>
          )}
        </div>
      )}

      {reading && (
        <SignedDocument
          title={reading.label}
          text={answers.find((a) => a.question_id === reading.id)?.value_text ?? ""}
          formName={intake.form?.name ?? null}
          clientName={clientName}
          firmName={firmName}
          signedAt={intake.signed_at ?? intake.submitted_at}
          signedIp={intake.signed_ip}
          signature={signatureFile}
          onClose={() => setReading(null)}
        />
      )}
    </li>
  );
}

function CopyLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The link is on screen and selectable either way.
      setCopied(false);
    }
  }

  return (
    <div className="flex items-center gap-2 rounded-md bg-surface p-2">
      <code className="min-w-0 flex-1 truncate text-xs" dir="ltr">
        {link}
      </code>
      <button
        type="button"
        onClick={copy}
        className="shrink-0 rounded px-2 py-1 text-xs font-semibold text-brand hover:bg-brand/10"
      >
        {copied ? "הועתק" : "העתק"}
      </button>
    </div>
  );
}
