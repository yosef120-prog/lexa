import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import {
  clearIdMismatch,
  CLIENT_FIELD_LABEL,
  INTAKE_STATUS_LABEL,
  intakeLink,
  leadReadiness,
  listAllIntakes,
  listForms,
  listOutstandingDocuments,
  listQuestions,
  markIntakeReviewed,
  revokeIntake,
  sendLeadIntake,
  type ClientField,
  type IntakeForm,
  type IntakeOverview,
  type IntakeStatus,
} from "@/lib/intake";
import { intakeMessage, toWhatsAppNumber, whatsAppLink } from "@/lib/whatsapp";
import { IntakeBuilder } from "@/components/intake-builder";
import { Button, Card, ErrorNote } from "@/components/ui";

const STATUS_LOOK: Record<IntakeStatus, string> = {
  sent: "bg-ground text-ink-soft",
  opened: "bg-warning/15 text-warning",
  partial: "bg-warning/15 text-warning",
  submitted: "bg-brand/15 text-brand",
  revoked: "bg-danger/10 text-danger line-through",
};

/**
 * Questionnaires, as a place rather than a setting.
 *
 * Two halves, in the order somebody arrives with them. First: who owes what,
 * which is the question that brings anyone here. Second: what we ask, which is
 * edited far less often but is the reason the first half looks the way it does.
 */
export function QuestionnairesScreen({ onOpenClient }: { onOpenClient: (id: string) => void }) {
  const [intakes, setIntakes] = useState<IntakeOverview[]>([]);
  // Which documents each partial questionnaire is still waiting on. Fetched
  // once for the whole screen rather than per row: "חסרים מסמכים" without
  // saying which is the state this screen exists to resolve.
  const [owed, setOwed] = useState<Map<string, string[]>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [all, outstanding] = await Promise.all([
        listAllIntakes(),
        listOutstandingDocuments(),
      ]);
      setIntakes(all);
      setOwed(new Map(outstanding.map((o) => [o.id, o.documents])));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Grouped by what the firm has to do about each, not by date. Nothing is a
  // group of its own until it has something in it.
  // Expiry is not a status in the table — a link nobody opened simply stops
  // working on its date — so the screen works it out. A dead link filed under
  // "with the client" is a thing the firm waits for that will never arrive.
  const out = (i: IntakeOverview) => i.status === "sent" || i.status === "opened";
  const dead = (i: IntakeOverview) => new Date(i.expires_at).getTime() <= Date.now();

  const groups: Array<{ label: string; rows: IntakeOverview[]; tone?: "good" | "warn" }> = [
    {
      // Only the ones nobody has looked at yet. A group that keeps a
      // questionnaire after it was read is a group that never empties, and a
      // list that never empties stops being read at all.
      label: "חזרו — ממתינים לך",
      rows: intakes.filter((i) => i.status === "submitted" && !i.reviewed_at),
      tone: "good" as const,
    },
    {
      label: "חסרים מסמכים",
      rows: intakes.filter((i) => i.status === "partial"),
      tone: "warn" as const,
    },
    {
      label: "אצל הלקוח",
      rows: intakes.filter((i) => out(i) && !dead(i)),
    },
    {
      label: "פג תוקף — לא חזרו",
      rows: intakes.filter((i) => out(i) && dead(i)),
    },
    {
      label: "חזרו, וקראת",
      rows: intakes.filter((i) => i.status === "submitted" && i.reviewed_at),
    },
    {
      // Cancelled ones were in no group at all, which left the count at the
      // top of the screen larger than everything under it.
      label: "בוטלו",
      rows: intakes.filter((i) => i.status === "revoked"),
    },
  ].filter((g) => g.rows.length > 0);

  return (
    <div className="mx-auto w-full max-w-3xl 2xl:max-w-5xl p-4 sm:p-6">
      <div className="mb-5">
        <h1 className="font-display text-3xl font-semibold tracking-tight">שאלונים</h1>
        <p className="text-sm text-muted">
          {loading ? "טוען..." : `${intakes.length} נשלחו מאז ומעולם`}
        </p>
      </div>

      {error && <div className="mb-4"><ErrorNote>{error}</ErrorNote></div>}

      <LeadSend onSent={reload} />

      {!loading && intakes.length === 0 && (
        <Card className="mb-5 text-sm text-ink-soft">
          עוד לא נשלח שאלון. שולחים אחד מכרטיס הלקוח, או מכאן למי שעוד אינו לקוח — והוא נוחת
          כאן.
        </Card>
      )}

      {groups.map((g) => (
        <section key={g.label} className="mb-5">
          <h2
            className={`mb-1.5 text-xs font-bold tracking-wide ${
              g.tone === "good" ? "text-brand" : g.tone === "warn" ? "text-warning" : "text-muted"
            }`}
          >
            {g.label}
          </h2>
          <Card className="p-0">
            <ul className="flex flex-col divide-y divide-rule">
              {g.rows.map((i) => (
                <Row
                  key={i.id}
                  intake={i}
                  documents={owed.get(i.id) ?? []}
                  onOpenClient={onOpenClient}
                  onChanged={reload}
                />
              ))}
            </ul>
          </Card>
        </section>
      ))}

      <IntakeBuilder />
    </div>
  );
}

function Row({
  intake,
  documents,
  onOpenClient,
  onChanged,
}: {
  intake: IntakeOverview;
  /** What this questionnaire is still waiting on, if anything. */
  documents: string[];
  onOpenClient: (id: string) => void;
  onChanged: () => Promise<void>;
}) {
  const [showLink, setShowLink] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const live =
    intake.status === "sent" || intake.status === "opened" || intake.status === "partial";
  const daysLeft = Math.ceil((new Date(intake.expires_at).getTime() - Date.now()) / 86_400_000);

  async function act(run: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await run();
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-col gap-1.5 px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <span
            className={`shrink-0 rounded px-1.5 py-0.5 text-xs font-semibold ${STATUS_LOOK[intake.status]}`}
          >
            {INTAKE_STATUS_LABEL[intake.status]}
          </span>
          {intake.client ? (
            <button
              type="button"
              onClick={() => onOpenClient(intake.client!.id)}
              // Twenty pixels tall before this, which is a thumb's worth of
              // guesswork. The baseline stays where it was; only the box the
              // finger has to find grows.
              className="truncate py-1.5 text-sm font-semibold underline-offset-2 hover:underline"
            >
              {intake.client.name}
            </button>
          ) : (
            // Nobody to name yet: either the card is still to be opened from
            // the answers, or there was one and somebody deleted it. The
            // second is not a new client and must not read as one.
            <span className="truncate text-sm font-semibold text-ink-soft">
              {intake.client_id ? "הלקוח נמחק" : "לקוח חדש"}
            </span>
          )}
          <span className="truncate text-xs text-muted">{intake.form?.name}</span>
        </div>

        <div className="flex shrink-0 gap-1">
          {intake.status === "submitted" && !intake.reviewed_at && (
            <button
              type="button"
              onClick={() => act(() => markIntakeReviewed(intake.id))}
              disabled={busy}
              className="rounded px-2 py-1 text-xs font-semibold text-ink-soft hover:bg-rule/50 disabled:opacity-50"
            >
              ראיתי
            </button>
          )}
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
                onClick={() => act(() => revokeIntake(intake.id))}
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

      <span className="text-xs text-muted">
        נשלח {new Date(intake.created_at).toLocaleDateString("he-IL")}
        {intake.opened_at && ` · נפתח ${new Date(intake.opened_at).toLocaleDateString("he-IL")}`}
        {intake.submitted_at &&
          ` · הוגש ${new Date(intake.submitted_at).toLocaleDateString("he-IL")}`}
        {live && ` · ${daysLeft > 0 ? `תקף עוד ${daysLeft} ימים` : "פג"}`}
      </span>

      {intake.client_resolution && (
        <span className="text-xs text-ink-soft">
          {RESOLUTION_LABEL[intake.client_resolution]}
        </span>
      )}

      {/* Two different identity numbers for one client. Left for the firm
          rather than resolved: the card may be right and the client mistyped,
          or the card may be holding somebody else's number, and only the firm
          can look at the document and say. */}
      {intake.id_mismatch && (
        <div className="rounded-md bg-danger/10 p-2.5 text-xs text-danger">
          <p className="font-semibold">מספר הזהות שנמסר אינו המספר שבכרטיס הלקוח.</p>
          <p className="mt-0.5">
            בשאלון נמסר <span className="font-semibold" dir="ltr">{intake.id_mismatch}</span>. הכרטיס
            לא שונה. בדוק מול המסמכים לפני שמסתמכים על מה שהגיע.
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-3">
            {intake.client && (
              <button
                type="button"
                onClick={() => onOpenClient(intake.client!.id)}
                className="flex min-h-11 items-center font-semibold underline underline-offset-2"
              >
                פתח את כרטיס הלקוח
              </button>
            )}
            {/* The notice asks the firm to look at a document. Once somebody
                has, there was no way to say so and it stayed on the screen —
                including on questionnaires long since cancelled. */}
            <button
              type="button"
              onClick={() => act(() => clearIdMismatch(intake.id))}
              disabled={busy}
              className="flex min-h-11 items-center font-semibold underline
                         underline-offset-2 disabled:opacity-50"
            >
              בדקתי — הסר את ההערה
            </button>
          </div>
        </div>
      )}

      {/* A client the firm may already act against, opened by filling in a
          form. Said on the row, because nobody opened this card by hand and
          so nobody has looked at the check. */}
      {intake.conflict && intake.conflict.hit_count > 0 && intake.client && (
        <button
          type="button"
          onClick={() => onOpenClient(intake.client!.id)}
          className="rounded-md bg-danger/10 p-2.5 text-start text-xs font-semibold text-danger"
        >
          בדיקת ניגוד עניינים מצאה{" "}
          {intake.conflict.hit_count === 1 ? "התאמה אחת" : `${intake.conflict.hit_count} התאמות`} לשם
          או למספר הזהות שנמסרו. בדוק לפני שמתחילים לטפל.
        </button>
      )}

      {intake.status === "partial" && documents.length > 0 && (
        <div className="rounded-md bg-warning/10 p-2.5">
          <p className="text-xs font-semibold text-ink-soft">
            {documents.length === 1 ? "מסמך שעוד לא הגיע:" : "מסמכים שעוד לא הגיעו:"}
          </p>
          <ul className="mt-1 flex flex-col gap-0.5">
            {documents.map((label) => (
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

      {intake.status === "partial" && (
        <span className="text-xs text-ink-soft">
          הלקוח יכול להשלים באותו קישור — שלח לו אותו שוב.
        </span>
      )}

      {showLink && <CopyLink link={intakeLink(intake.token)} />}
      {error && <ErrorNote>{error}</ErrorNote>}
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
    <div className="flex items-center gap-2 rounded-md bg-ground p-2">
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

const RESOLUTION_LABEL: Record<NonNullable<IntakeOverview["client_resolution"]>, string> = {
  created: "נפתח כרטיס לקוח חדש מהתשובות",
  national_id: "שויך ללקוח קיים — לפי מספר הזהות",
  phone: "שויך ללקוח קיים — לפי הטלפון והשם (בלי תעודת זהות ישראלית)",
};

/**
 * A questionnaire for somebody who is not a client yet.
 *
 * Somebody calls about selling their flat. Rather than typing their details
 * into a card while they spell their name, the firm sends the form, and the
 * answers open the card — or find the one already here.
 */
function LeadSend({ onSent }: { onSent: () => Promise<void> }) {
  const { membership } = useAuth();
  const [open, setOpen] = useState(false);
  const [forms, setForms] = useState<Array<IntakeForm & { lacking: ClientField[] }>>([]);
  const [loaded, setLoaded] = useState(false);
  const [phone, setPhone] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  const [link, setLink] = useState<{ url: string; formName: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    (async () => {
      try {
        const all = await listForms();
        // Asked for each form here so a form that cannot go out says why
        // before anybody clicks it, rather than refusing afterwards.
        const withReadiness = await Promise.all(
          all.map(async (f) => ({ ...f, lacking: leadReadiness(await listQuestions(f.id)) })),
        );
        setForms(withReadiness);
        setLoaded(true);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [open]);

  async function send(form: IntakeForm) {
    if (!membership) return;
    setSending(form.id);
    setError(null);
    try {
      const intake = await sendLeadIntake(membership.org_id, form.id);
      setLink({ url: intakeLink(intake.token), formName: form.name });
      await onSent();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(null);
    }
  }

  if (!open) {
    return (
      <div className="mb-5">
        <Button onClick={() => setOpen(true)}>שלח שאלון למי שעוד אינו לקוח</Button>
      </div>
    );
  }

  const number = toWhatsAppNumber(phone);
  const message = link
    ? intakeMessage({
        clientName: "",
        firmName: membership?.org_name ?? "",
        formName: link.formName,
        link: link.url,
      })
    : "";

  return (
    <Card className="mb-5 flex flex-col gap-3">
      <div>
        <h2 className="font-bold">שאלון למי שעוד אינו לקוח</h2>
        <p className="mt-1 text-sm text-ink-soft">
          השאלון מבקש שם מלא, טלפון נייד ומספר זהות (עם בדיקת ספרת ביקורת). כשהוא חוזר, המערכת
          מחפשת לקוח עם אותו מספר זהות — ולמי שאין תעודת זהות ישראלית, אותו טלפון ושם. אם יש —
          התשובות והמסמכים נוחתים בכרטיס שלו. אם אין — נפתח כרטיס לקוח חדש, אחרי בדיקת ניגוד
          עניינים.
        </p>
      </div>

      {error && <ErrorNote>{error}</ErrorNote>}

      {link ? (
        <div className="flex flex-col gap-2 rounded-md bg-brand/5 p-3">
          <p className="text-sm font-semibold">הקישור מוכן</p>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold text-ink-soft">
              טלפון לשליחה בוואטסאפ (לא חובה, לא נשמר)
            </span>
            <input
              type="tel"
              dir="ltr"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="050-0000000"
              className="rounded-md border border-rule bg-surface px-3 py-2 text-base outline-none
                         focus:border-brand focus:ring-2 focus:ring-brand/20"
            />
          </label>
          <a
            href={whatsAppLink(number, message)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2 rounded-md bg-[#25D366]
                       px-4 py-2.5 text-sm font-semibold text-white hover:brightness-95"
          >
            שלח בוואטסאפ
          </a>
          {!number && (
            <p className="text-xs text-muted">
              בלי מספר, וואטסאפ ייפתח עם ההודעה מוכנה ויבקש לבחור נמען.
            </p>
          )}
          <CopyLink link={link.url} />
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => {
                setLink(null);
                setPhone("");
              }}
              className="text-xs text-brand underline underline-offset-2"
            >
              שלח לעוד מישהו
            </button>
            <button
              type="button"
              onClick={() => {
                setLink(null);
                setPhone("");
                setOpen(false);
              }}
              className="text-xs text-ink-soft underline underline-offset-2"
            >
              סגור
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {forms.length === 0 && (
            <p className="text-sm text-muted">
              {loaded ? "עוד לא הוגדר שאלון. צור אחד למטה." : "טוען שאלונים..."}
            </p>
          )}
          {/* One link per person. Unlike a client card, there is nobody to hang
              an existing link off, so every click is a new one. */}
          {forms.map((f) => (
            <div
              key={f.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-ground p-3"
            >
              <div className="flex min-w-0 flex-col">
                <span className="text-sm font-semibold">{f.name}</span>
                {f.lacking.length > 0 && (
                  <span className="text-xs text-muted">
                    {f.lacking.length === 1 ? "חסרה שאלה שמסומנת" : "חסרות שאלות שמסומנות"}{" "}
                    {f.lacking.map((x) => `״${CLIENT_FIELD_LABEL[x]}״`).join(", ")} — סמן
                    בעריכת השאלון למטה.
                  </span>
                )}
              </div>
              <Button
                onClick={() => send(f)}
                disabled={sending !== null || f.lacking.length > 0}
                className="shrink-0"
              >
                {sending === f.id ? "יוצר..." : "צור קישור"}
              </Button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="self-start text-xs text-ink-soft underline underline-offset-2"
          >
            ביטול
          </button>
        </div>
      )}
    </Card>
  );
}
