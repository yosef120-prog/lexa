import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { SearchBox } from "@/components/search-box";
import { ReminderBanner } from "@/components/reminder-banner";
import { ClientsScreen } from "@/screens/ClientsScreen";
import { ClientScreen } from "@/screens/ClientScreen";
import { MattersScreen } from "@/screens/MattersScreen";
import { MatterScreen } from "@/screens/MatterScreen";
import { DiaryScreen } from "@/screens/DiaryScreen";
import { TasksScreen } from "@/screens/TasksScreen";
import { TeamScreen } from "@/screens/TeamScreen";
import { QuestionnairesScreen } from "@/screens/QuestionnairesScreen";
import { SettingsScreen } from "@/screens/SettingsScreen";
import { getFirm, logoUrl } from "@/lib/invitations";
import { loadSnapshot, type Snapshot } from "@/lib/dashboard";

const ROLE_LABEL: Record<string, string> = {
  owner: "בעלים",
  lawyer: "עורך דין",
  intern: "מתמחה",
  secretary: "מזכירה",
};

type Tab = "matters" | "tasks" | "diary" | "clients" | "intakes" | "team";

/**
 * One drawing per destination, for the phone's bar.
 *
 * Six words at eleven pixels in a row is a wall of Hebrew, and the eye reads
 * none of it: it counts positions instead. A shape is recognised before it is
 * read, which is the whole point of a bar you tap without looking. The label
 * stays under it — an icon alone is a guess — and goes up to twelve pixels.
 *
 * Drawn here rather than pulled from a library: six outlines at one stroke
 * width are not worth a dependency, and they match the gear already in the
 * header.
 */
const ICON: Record<Tab, string> = {
  // A building.
  team: "M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16M15 10h4a1 1 0 0 1 1 1v10M3 21h18M8 8h3M8 12h3M8 16h3",
  // A folder.
  matters:
    "M3 7a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z",
  // Two people.
  clients:
    "M15.5 20v-1.5a3.5 3.5 0 0 0-3.5-3.5H7a3.5 3.5 0 0 0-3.5 3.5V20M9.5 11.5a3.25 3.25 0 1 0 0-6.5 3.25 3.25 0 0 0 0 6.5M20.5 20v-1.5a3.5 3.5 0 0 0-2.6-3.37M15.4 5.2a3.25 3.25 0 0 1 0 6.1",
  // A clipboard with lines.
  intakes:
    "M9 4h6v2.5H9zM9 5H7a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2M9 11h6M9 15h4",
  // A calendar.
  diary:
    "M4 7a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 10h16M8 4v4M16 4v4",
  // A ticked box.
  tasks:
    "M4 6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM8.5 12l2.5 2.5L16 9.5",
};

// The firm screen earns its place here. It was reachable only by tapping the
// firm's name in the header, which is fine on a desktop and invisible on a
// phone — and it holds the questionnaire builder, which is not a once-a-year
// screen but the one a firm returns to whenever a question needs rewording.
//
// Signing out gave up the slot. It is not a destination, it is the end of a
// session, and it belongs with the account rather than in the same row as the
// diary.
/**
 * The number beside a destination.
 *
 * Not a decoration and not a total for its own sake: each one is work sitting
 * behind that word. A diary count is late appointments only, so it is the one
 * that goes red — "3 תיקים" is a workload and "3 מועדים שעברו" is a problem,
 * and the two must not look alike.
 */
const COUNT: Record<Tab, (s: Snapshot) => number> = {
  team: () => 0,
  matters: (s) => s.matters.open,
  clients: (s) => s.clients,
  intakes: (s) => s.intakes.waiting,
  diary: (s) => s.diary.overdue,
  tasks: (s) => s.tasks.open,
};

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "team", label: "המשרד" },
  { id: "matters", label: "תיקים" },
  { id: "clients", label: "לקוחות" },
  { id: "intakes", label: "שאלונים" },
  { id: "diary", label: "יומן" },
  { id: "tasks", label: "משימות" },
];

/**
 * The signed-in shell.
 *
 * Navigation is local state rather than routes: nothing here is worth a link
 * yet. When sharing a matter with a colleague becomes a thing people do, that
 * is the moment for URLs.
 *
 * The same tabs appear along the top on a desktop and along the bottom on a
 * phone — where a thumb is, and where the brief asked for them.
 */
export function AppShell() {
  const { membership, session } = useAuth();
  // The firm screen is where the day starts: it opens on what needs doing
  // rather than on a list of every matter ever opened.
  const [tab, setTab] = useState<Tab>("team");
  const [openMatter, setOpenMatter] = useState<string | null>(null);
  const [openClient, setOpenClient] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [logo, setLogo] = useState<string | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);

  // The firm's own mark, in the header. Fetched once; a failure here leaves the
  // name doing the job it already did.
  useEffect(() => {
    getFirm()
      .then((f) => setLogo(logoUrl(f?.logo_path ?? null)))
      .catch(() => setLogo(null));
  }, [settings]);

  // Read again on every move between screens. A number that was right when
  // the session started and wrong ever since is worse than no number.
  //
  // Named rather than inline because a screen that changes one of these
  // numbers needs to say so: closing a date in the diary has to move the red
  // count beside it, or the thing looks broken for as long as you stay there.
  const loadCounts = useCallback(async () => {
    try {
      setSnap(await loadSnapshot());
    } catch (e) {
      console.warn("dashboard unavailable", e);
    }
  }, []);

  useEffect(() => {
    void loadCounts();
  }, [loadCounts, tab, settings]);

  if (!membership) return null;

  function go(next: Tab) {
    setSettings(false);
    setTab(next);
    setOpenMatter(null);
    setOpenClient(null);
  }

  function openMatterFrom(id: string) {
    setTab("matters");
    setOpenClient(null);
    setOpenMatter(id);
  }

  function openClientFrom(id: string) {
    setTab("clients");
    setOpenMatter(null);
    setOpenClient(id);
  }

  return (
    <div className="flex min-h-full">
      {/* The desk, on a desk.
          Six words in a row along the top is a prototype's navigation: it
          works, and it says nothing about where you are. A column of them,
          each with its drawing, is what every system a firm already uses
          looks like — and on a wide screen the room was always there. Below
          1024px there is none, so the row of tabs stays. */}
      <aside
        className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col bg-sidebar py-5 lg:flex"
        aria-label="ניווט"
      >
        <div className="flex items-center gap-2.5 px-5 pb-5">
          {logo ? (
            <img
              src={logo}
              alt=""
              className="h-8 w-8 shrink-0 rounded-lg object-contain"
            />
          ) : (
            <span
              aria-hidden
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-brand
                         font-display text-base font-bold text-white"
            >
              {membership.org_name.trim().charAt(0)}
            </span>
          )}
          <span className="text-[1.0625rem] font-bold tracking-[0.08em] text-white">
            LEXA
          </span>
        </div>

        <p className="border-b border-sidebar-line px-5 pb-5 text-xs leading-relaxed text-sidebar-dim">
          {membership.org_name}
        </p>

        <div className="flex flex-col gap-0.5 px-3 pt-3.5">
          {TABS.map((t) => {
            const here = tab === t.id && !settings;
            return (
              <button
                type="button"
                key={t.id}
                onClick={() => go(t.id)}
                aria-current={here ? "page" : undefined}
                className={`relative flex items-center gap-3 rounded-lg px-3 py-2.5 text-start
                            text-[0.9375rem] transition-colors ${
                              here
                                ? "bg-brand/20 font-semibold text-white"
                                : "font-medium text-sidebar-soft hover:bg-white/5 hover:text-white"
                            }`}
              >
                {/* Colour alone would be the only thing saying "you are
                    here". The bar says it again, in shape. */}
                {here && (
                  <span
                    aria-hidden
                    className="absolute inset-y-2 -start-3 w-[3px] rounded-e-full bg-accent"
                  />
                )}
                <svg
                  viewBox="0 0 24 24"
                  className={`h-[19px] w-[19px] shrink-0 ${here ? "text-accent" : ""}`}
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d={ICON[t.id]}
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                {t.label}
                {snap && COUNT[t.id](snap) > 0 && (
                  <span
                    className={`ms-auto rounded-full px-2 py-0.5 text-xs font-bold tabular-nums ${
                      t.id === "diary"
                        ? "bg-danger text-white"
                        : here
                          ? "bg-accent text-sidebar"
                          : "bg-white/10 text-sidebar-soft"
                    }`}
                  >
                    {COUNT[t.id](snap)}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setSettings(true)}
          aria-current={settings ? "page" : undefined}
          className={`mt-auto mx-3 flex items-center gap-3 rounded-lg px-3 py-2.5 text-start text-sm
                      transition-colors ${
                        settings
                          ? "bg-brand/20 font-semibold text-white"
                          : "text-sidebar-dim hover:bg-white/5 hover:text-white"
                      }`}
        >
          <svg
            viewBox="0 0 24 24"
            className="h-[18px] w-[18px] shrink-0"
            fill="none"
            aria-hidden="true"
          >
            <circle
              cx="12"
              cy="12"
              r="3"
              stroke="currentColor"
              strokeWidth="1.8"
            />
            <path
              d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          הגדרות המשרד
        </button>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="border-b border-rule bg-surface">
          {/* All of this is the sidebar's job once there is a sidebar. */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-3 sm:px-6 sm:pt-4 lg:hidden">
            <div className="flex items-center gap-2 sm:gap-3">
              {logo ? (
                <img
                  src={logo}
                  alt=""
                  className="h-7 w-7 shrink-0 rounded object-contain"
                />
              ) : (
                <span className="text-lg font-bold tracking-tight">LEXA</span>
              )}
              <button
                type="button"
                onClick={() => {
                  setSettings(false);
                  go("team");
                }}
                // py so a thumb has something to hit: on a phone this is the
                // way to the firm's own screen, and it was twenty pixels tall.
                className={`truncate py-1.5 text-sm underline-offset-4 hover:underline ${
                  tab === "team" && !settings
                    ? "font-semibold text-brand"
                    : "text-muted"
                }`}
              >
                {membership.org_name}
              </button>
            </div>

            <button
              type="button"
              onClick={() => setSettings(true)}
              aria-label="הגדרות המשרד"
              aria-current={settings ? "page" : undefined}
              className={`rounded-md p-2 transition-colors hover:bg-rule/50 ${
                settings ? "text-brand" : "text-ink-soft"
              }`}
            >
              <svg
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                aria-hidden="true"
              >
                <circle
                  cx="12"
                  cy="12"
                  r="3"
                  stroke="currentColor"
                  strokeWidth="1.8"
                />
                <path
                  d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>

          <div className="flex items-center gap-4 px-4 py-3 sm:px-6">
            <div className="min-w-0 flex-1">
              <SearchBox
                onOpenMatter={openMatterFrom}
                onOpenClient={openClientFrom}
              />
            </div>
            {/* Who you are signed in as. It tells you what you already know,
              so it is the first thing to go when the row gets tight. */}
            <span className="hidden shrink-0 text-sm text-ink-soft lg:inline">
              {session?.user.email}
              <span className="mx-1.5 text-rule-strong">·</span>
              {ROLE_LABEL[membership.role] ?? membership.role}
            </span>
          </div>

          <nav className="hidden gap-1 px-6 sm:flex lg:hidden">
            {TABS.map((t) => (
              <button
                type="button"
                key={t.id}
                onClick={() => go(t.id)}
                aria-current={tab === t.id ? "page" : undefined}
                className={`-mb-px border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors ${
                  tab === t.id
                    ? "border-brand text-brand"
                    : "border-transparent text-ink-soft hover:text-ink"
                }`}
              >
                {t.label}
              </button>
            ))}
          </nav>
        </header>

        {/* Outside main, and under the header on every tab: a hearing tomorrow is
          not a property of whichever screen happens to be open. */}
        <ReminderBanner
          onOpenMatter={openMatterFrom}
          onOpenClient={openClientFrom}
        />

        {/* Padded at the bottom so the fixed phone navigation never covers the
          last row of a list. */}
        <main className="flex-1 pb-20 sm:pb-0">
          {settings ? (
            <SettingsScreen onClose={() => setSettings(false)} />
          ) : tab === "clients" && openClient ? (
            <ClientScreen
              clientId={openClient}
              onBack={() => setOpenClient(null)}
              onOpenMatter={openMatterFrom}
              onOpenIntakes={() => go("intakes")}
            />
          ) : tab === "clients" ? (
            <ClientsScreen onOpenClient={openClientFrom} />
          ) : tab === "intakes" ? (
            <QuestionnairesScreen onOpenClient={openClientFrom} />
          ) : tab === "team" ? (
            <TeamScreen
              snap={snap}
              go={{
                matters: () => go("matters"),
                tasks: () => go("tasks"),
                diary: () => go("diary"),
                clients: () => go("clients"),
                intakes: () => go("intakes"),
                client: openClientFrom,
              }}
            />
          ) : tab === "tasks" && !openMatter ? (
            <TasksScreen onOpenMatter={openMatterFrom} />
          ) : tab === "diary" && !openMatter ? (
            <DiaryScreen
              onOpenMatter={openMatterFrom}
              onCountsChanged={() => void loadCounts()}
            />
          ) : openMatter ? (
            <MatterScreen
              matterId={openMatter}
              onBack={() => setOpenMatter(null)}
            />
          ) : (
            <MattersScreen
              onGoToClients={() => go("clients")}
              onOpenMatter={setOpenMatter}
            />
          )}
        </main>
      </div>

      <nav
        className="fixed inset-x-0 bottom-0 z-30 flex border-t border-rule bg-surface
                   pb-[env(safe-area-inset-bottom)] sm:hidden"
        aria-label="ניווט"
      >
        {TABS.map((t) => (
          <button
            type="button"
            key={t.id}
            onClick={() => go(t.id)}
            aria-current={tab === t.id ? "page" : undefined}
            className={`flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5
                        border-t-2 px-0.5 text-xs font-semibold ${
                          tab === t.id
                            ? "border-brand text-brand"
                            : "border-transparent text-muted"
                        }`}
          >
            <span className="relative">
              {snap && COUNT[t.id](snap) > 0 && (
                <span
                  aria-hidden
                  className={`absolute -top-0.5 end-0 h-2 w-2 rounded-full ring-2 ring-surface ${
                    t.id === "diary" ? "bg-danger" : "bg-brand"
                  }`}
                />
              )}
              <svg
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d={ICON[t.id]}
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            {t.label}
          </button>
        ))}
      </nav>
    </div>
  );
}
