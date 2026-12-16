import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import type { Snapshot } from "@/lib/dashboard";
import { listOutstandingDocuments, type OutstandingIntake } from "@/lib/intake";
import { formatMoney } from "@/lib/billing";
import { firstName } from "@/lib/hebrew";
import { Card } from "@/components/ui";

type Go = {
  matters: () => void;
  tasks: () => void;
  diary: () => void;
  clients: () => void;
  /** The questionnaires screen, whose first group is the one this row names. */
  intakes: () => void;
  /** Straight to one client's card, because chasing a document starts there. */
  client: (id: string) => void;
};

/**
 * The first thing a lawyer sees in the morning.
 *
 * Ordered by what it costs to miss. A hearing that has passed and a task that
 * is late come first, and they are the only things allowed to be red; a
 * questionnaire that came back is good news and wears the brand colour. The
 * counts sit underneath because they are worth a glance and not a decision.
 *
 * Every row goes somewhere. A number that names a problem and cannot be acted
 * on is a worse version of not showing it.
 */
export function Dashboard({ go, snap }: { go: Go; snap: Snapshot | null }) {
  const { session } = useAuth();
  const [owed, setOwed] = useState<OutstandingIntake[]>([]);

  // The counts come from the shell, which needs them anyway for the numbers
  // beside each destination. Fetching them twice on the one screen that shows
  // both would be two round trips for one set of figures.
  useEffect(() => {
    // Loaded separately so a failure here costs the list and not the screen.
    listOutstandingDocuments()
      .then(setOwed)
      .catch((e) => console.warn("outstanding documents unavailable", e));
  }, []);

  const hour = new Date().getHours();
  const greeting =
    hour < 12 ? "בוקר טוב" : hour < 18 ? "צהריים טובים" : "ערב טוב";
  // Under a greeting that changes three times a day, the day itself. A diary
  // and a deadline are what this screen is about; knowing which day it is is
  // not decoration.
  const today = new Intl.DateTimeFormat("he-IL", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Jerusalem",
  }).format(new Date());
  const greetBy = firstName(
    session?.user.user_metadata?.full_name as string | undefined,
  );

  const needs = snap
    ? [
        // Both wordings, because "1 משימות באיחור" is not Hebrew and this is
        // the line a lawyer reads first in the morning.
        {
          n: snap.diary.overdue,
          label: "מועדים שעברו ולא נסגרו",
          one: "מועד שעבר ולא נסגר",
          tone: "danger" as const,
          onClick: go.diary,
        },
        {
          n: snap.tasks.overdue,
          label: "משימות באיחור",
          one: "משימה באיחור",
          tone: "danger" as const,
          onClick: go.tasks,
        },
        {
          n: snap.intakes.arrived,
          label: "שאלונים שחזרו וטרם נקראו",
          one: "שאלון שחזר וטרם נקרא",
          tone: "good" as const,
          // The questionnaires screen, not the clients table. Both of these
          // rows used to land on a list of names, which is not where the
          // answers are: the screen that opens here has "חזרו — ממתינים לך"
          // at the top of it.
          onClick: go.intakes,
        },
        // The questionnaires missing documents are not counted here. A number
        // cannot be chased; the list below names the client and the documents.
        {
          n: snap.diary.soon,
          label: "מועדים בשבוע הקרוב",
          one: "מועד בשבוע הקרוב",
          tone: "warn" as const,
          onClick: go.diary,
        },
      ].filter((r) => r.n > 0)
    : [];

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight">
          {greeting}
          {greetBy ? `, ${greetBy}` : ""}
        </h1>
        <p className="mt-1 text-sm text-muted">{today}</p>
      </div>

      {!snap ? (
        <Card className="text-sm text-muted">טוען...</Card>
      ) : (
        <>
          {needs.length > 0 ? (
            <Card className="flex flex-col gap-0 p-0">
              {needs.map((r, i) => (
                <button
                  type="button"
                  key={r.label}
                  onClick={r.onClick}
                  className={`flex items-center gap-3 px-4 py-3 text-start hover:bg-ground ${
                    i > 0 ? "border-t border-rule" : ""
                  }`}
                >
                  {/* The number carries the weight, so it is the thing sized
                      and coloured — the words next to it are the caption. */}
                  <span
                    className={`w-10 shrink-0 text-2xl font-bold tabular-nums ${
                      r.tone === "danger"
                        ? "text-danger"
                        : r.tone === "good"
                          ? "text-brand"
                          : "text-warning"
                    }`}
                  >
                    {r.n}
                  </span>
                  <span className="flex-1 text-sm font-semibold">
                    {r.n === 1 ? r.one : r.label}
                  </span>
                  <span className="shrink-0 text-muted">←</span>
                </button>
              ))}
            </Card>
          ) : owed.length === 0 ? (
            <Card className="text-sm text-ink-soft">
              אין מועד שעבר, משימה באיחור או שאלון שממתין. הכל מטופל.
            </Card>
          ) : null}

          {/* Named, not counted.
              "1 questionnaires missing documents" is a number a firm can read
              and cannot act on: not which client, not what to ask for, not
              whether it is one document or four. Chasing a document means
              phoning somebody and saying its name, so the name is what this
              shows — and the row opens that client's card. */}
          {owed.length > 0 && (
            <div>
              <h2 className="mb-2.5 text-xs font-bold tracking-[0.1em] text-muted">
                מסמכים שהלקוח עוד לא שלח
              </h2>
              {/* The one thing on this screen somebody has to chase wears a
                  stripe in the colour of the thing being chased. */}
              <Card className="flex flex-col gap-0 border-s-[3px] border-s-warning p-0">
                {owed.map((intake, i) => (
                  <button
                    type="button"
                    key={intake.id}
                    onClick={() => intake.client && go.client(intake.client.id)}
                    className={`flex flex-col gap-1.5 px-4 py-3 text-start hover:bg-ground ${
                      i > 0 ? "border-t border-rule" : ""
                    }`}
                  >
                    <span className="flex items-baseline gap-2">
                      <span className="text-sm font-bold">
                        {intake.client?.name ?? "לקוח"}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-xs text-muted">
                        {intake.form?.name}
                      </span>
                      <span className="shrink-0 text-muted">←</span>
                    </span>

                    <ul className="flex flex-col gap-0.5">
                      {intake.documents.map((label) => (
                        <li key={label} className="text-sm text-ink-soft">
                          <span aria-hidden className="text-warning">
                            •{" "}
                          </span>
                          {label}
                        </li>
                      ))}
                    </ul>
                  </button>
                ))}
              </Card>
            </div>
          )}

          <div>
            <h2 className="mb-2.5 text-xs font-bold tracking-[0.1em] text-muted">
              המשרד במספרים
            </h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Tile
                n={snap.matters.open}
                label="תיקים פתוחים"
                icon="matters"
                onClick={go.matters}
              />
              <Tile
                n={snap.clients}
                label="לקוחות"
                icon="clients"
                onClick={go.clients}
              />
              <Tile
                n={snap.tasks.open}
                label="משימות פתוחות"
                icon="tasks"
                onClick={go.tasks}
              />
              <Tile
                n={snap.intakes.waiting}
                label="שאלונים בהמתנה"
                icon="intakes"
                onClick={go.intakes}
              />
            </div>

            {(snap.matters.onHold > 0 || snap.matters.closed > 0) && (
              <p className="mt-2 text-xs text-muted">
                ועוד {snap.matters.onHold} מושהים ו־{snap.matters.closed}{" "}
                סגורים.
              </p>
            )}
          </div>

          {/* Money last, and only for whoever may see it. An intern gets the
              screen without the figures rather than a firm that looks broke. */}
          {snap.money && (
            <div>
              <h2 className="mb-2.5 text-xs font-bold tracking-[0.1em] text-muted">
                כסף
              </h2>
              <div className="grid grid-cols-2 gap-3">
                <Money
                  dark
                  amount={snap.money.unbilled}
                  label="שעות שטרם חויבו"
                  hint="עבודה שנרשמה ואין עליה דרישת תשלום"
                />
                <Money
                  amount={snap.money.awaitingPayment}
                  label="דרישות שנשלחו וטרם שולמו"
                />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** One drawing per count, the same six the navigation uses. */
const TILE_ICON: Record<string, string> = {
  matters:
    "M3 7a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z",
  clients:
    "M15.5 20v-1.5a3.5 3.5 0 0 0-3.5-3.5H7a3.5 3.5 0 0 0-3.5 3.5V20M9.5 11.5a3.25 3.25 0 1 0 0-6.5 3.25 3.25 0 0 0 0 6.5",
  tasks:
    "M4 6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM8.5 12l2.5 2.5L16 9.5",
  intakes:
    "M9 4h6v2.5H9zM9 5H7a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2M9 11h6",
};

function Tile({
  n,
  label,
  icon,
  onClick,
}: {
  n: number;
  label: string;
  icon: keyof typeof TILE_ICON;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col items-center rounded-xl border border-rule/70 bg-surface p-4
                 text-center shadow-card transition-colors hover:border-brand/40 hover:bg-ground"
    >
      <span
        aria-hidden
        className="grid h-8 w-8 place-items-center rounded-lg bg-brand/10 text-brand"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none">
          <path
            d={TILE_ICON[icon]}
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span className="mt-3 font-display text-4xl font-semibold leading-none tabular-nums">
        {n}
      </span>
      <span className="mt-1.5 text-sm text-muted">{label}</span>
    </button>
  );
}

/**
 * Money, and the one card in the product on a dark ground.
 *
 * Work done and not yet billed is the figure a small firm loses track of, so
 * it is the figure the eye lands on first — not by being bigger than
 * everything else, but by being the only thing that is not white.
 */
function Money({
  amount,
  label,
  hint,
  dark,
}: {
  amount: number;
  label: string;
  hint?: string;
  dark?: boolean;
}) {
  return (
    <div
      className={`flex flex-col items-center rounded-xl p-4 text-center shadow-card ${
        dark ? "bg-sidebar text-white" : "border border-rule/70 bg-surface"
      }`}
    >
      <span className="font-display text-3xl font-semibold tabular-nums">
        {formatMoney(amount)}
      </span>
      <span
        className={`mt-1 text-sm ${dark ? "text-sidebar-soft" : "text-muted"}`}
      >
        {label}
      </span>
      {hint && (
        <span
          className={`mt-1 text-xs ${dark ? "text-sidebar-dim" : "text-muted"}`}
        >
          {hint}
        </span>
      )}
    </div>
  );
}
