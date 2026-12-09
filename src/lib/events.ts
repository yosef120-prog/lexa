import { supabase } from "@/lib/supabase";
import { describeDbError } from "@/lib/errors";
import { isDue, isMine, type CalendarEvent, type EventKind, type Reminder } from "@/lib/calendar-format";

export * from "@/lib/calendar-format";

const SELECT =
  "id, kind, title, location, starts_at, ends_at, all_day, settled_at, payment:payment_milestones(id), matter:matters(id, ref_no, name)";

function normalise(rows: unknown[]): CalendarEvent[] {
  return (rows ?? []).map((row) => {
    const { matter, payment, ...rest } = row as Omit<CalendarEvent, "matter" | "payment"> & {
      matter: unknown;
      payment: unknown;
    };
    const m = matter as CalendarEvent["matter"][] | CalendarEvent["matter"];
    return {
      ...rest,
      // Empty for anyone who may not see the firm's money, which is the right
      // answer for them: they get the ordinary close button.
      payment: Array.isArray(payment) ? (payment as { id: string }[]) : [],
      matter: Array.isArray(m) ? (m[0] ?? null) : m,
    };
  });
}

/**
 * Marking a date as dealt with.
 *
 * A plain update: unlike cancelling, the row stays visible to the read policy
 * afterwards, so there is nothing for a function to work around. The trigger on
 * the table undoes this by itself if the date is ever moved.
 */
export async function settleEvent(id: string): Promise<void> {
  await setSettled(id, new Date().toISOString());
}

/** Changed your mind: back into the list of what is still open. */
export async function reopenEvent(id: string): Promise<void> {
  await setSettled(id, null);
}

/**
 * The write both of those are.
 *
 * select() and the empty check are the point: the update policy on events
 * leaves an intern out, and an update that matches no row is not an error. So
 * without this the button would do nothing and say nothing, which is the worst
 * of the three possible outcomes.
 */
async function setSettled(id: string, value: string | null): Promise<void> {
  const { data, error } = await supabase
    .from("events")
    .update({ settled_at: value })
    .eq("id", id)
    .select("id");
  if (error) throw new Error(describeDbError(error));
  if ((data ?? []).length === 0) {
    throw new Error("אין לך הרשאה לשנות מועדים. בקש מעורך דין או מבעל המשרד.");
  }
}

/** Everything still ahead, plus anything already past that nobody closed off. */
export async function listUpcoming(): Promise<CalendarEvent[]> {
  const { data, error } = await supabase
    .from("events")
    .select(SELECT)
    .order("starts_at", { ascending: true });
  if (error) throw new Error(describeDbError(error));
  return normalise(data ?? []);
}

/**
 * What is asking for attention right now, for this person.
 *
 * The window is filtered in the database because most entries are outside it,
 * and decided in isDue because the exact edges -- an all-day deadline lasting
 * its whole day, an entry with no window at all -- are the part worth testing.
 */
export async function listDueReminders(userId: string): Promise<Reminder[]> {
  const { data, error } = await supabase
    .from("events")
    .select(
      "id, kind, title, location, starts_at, ends_at, all_day, settled_at, remind_at, created_by, payment:payment_milestones(id), matter:matters(id, ref_no, name, lead_user_id)",
    )
    .lte("remind_at", new Date().toISOString())
    // A date somebody has closed off is not asking for anything.
    .is("settled_at", null)
    .order("starts_at", { ascending: true })
    .limit(50);
  if (error) throw new Error(describeDbError(error));

  const rows = (data ?? []).map((row) => {
    const { matter, payment, ...rest } = row as Omit<Reminder, "matter" | "payment"> & {
      matter: unknown;
      payment: unknown;
    };
    const m = matter as Reminder["matter"][] | Reminder["matter"];
    return {
      ...rest,
      payment: Array.isArray(payment) ? (payment as { id: string }[]) : [],
      matter: Array.isArray(m) ? (m[0] ?? null) : m,
    } as Reminder;
  });

  const now = new Date();
  return rows.filter((e) => isDue(e, now) && isMine(e, userId));
}

export async function listMatterEvents(matterId: string): Promise<CalendarEvent[]> {
  const { data, error } = await supabase
    .from("events")
    .select(SELECT)
    .eq("matter_id", matterId)
    .order("starts_at", { ascending: true });
  if (error) throw new Error(describeDbError(error));
  return normalise(data ?? []);
}

/** Correcting an entry. The date is what usually changes: hearings move. */
export async function updateEvent(
  id: string,
  patch: {
    kind: EventKind;
    title: string;
    starts_at: string;
    all_day: boolean;
    location: string;
  },
): Promise<void> {
  const { error } = await supabase
    .from("events")
    .update({
      kind: patch.kind,
      title: patch.title.trim(),
      starts_at: patch.starts_at,
      all_day: patch.all_day,
      location: patch.location.trim() || null,
    })
    .eq("id", id);
  if (error) throw new Error(describeDbError(error));
}

const CANCEL_TROUBLE: Record<string, string> = {
  NOT_FOUND: "המועד כבר בוטל או נמחק.",
  FORBIDDEN: "אין לך הרשאה לבטל מועדים.",
};

/**
 * Cancelling, through a function rather than an update.
 *
 * A plain `update ... set deleted_at` succeeds but comes back empty, because
 * the read policy hides anything deleted — leaving the client unable to tell a
 * cancellation from a refusal.
 */
export async function cancelEvent(id: string, reason: string): Promise<void> {
  const { error } = await supabase.rpc("cancel_event", {
    p_event_id: id,
    p_reason: reason.trim() || null,
  });
  if (error) {
    const named = Object.keys(CANCEL_TROUBLE).find((k) => error.message.includes(k));
    if (named) throw new Error(CANCEL_TROUBLE[named]);
    throw new Error(describeDbError(error));
  }
}

export async function createEvent(input: {
  org_id: string;
  matter_id?: string | null;
  kind: EventKind;
  title: string;
  starts_at: string;
  all_day: boolean;
  location: string;
}): Promise<void> {
  const { error } = await supabase.from("events").insert({
    org_id: input.org_id,
    matter_id: input.matter_id ?? null,
    kind: input.kind,
    title: input.title.trim(),
    starts_at: input.starts_at,
    all_day: input.all_day,
    location: input.location.trim() || null,
  });
  if (error) throw new Error(describeDbError(error));
}
