import { useState } from "react";
import { daysAway, type CalendarEvent } from "@/lib/events";
import { EventForm } from "@/components/event-form";
import { EventRow } from "@/screens/DiaryScreen";
import { Card } from "@/components/ui";

export function MatterEvents({
  matterId,
  events,
  onChanged,
}: {
  matterId: string;
  events: CalendarEvent[];
  onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<CalendarEvent | null>(null);

  // The next thing due is the fact this panel exists to surface, so it is not
  // buried under a list of everything that ever happened.
  const next = events.find((e) => daysAway(e.starts_at) >= 0) ?? null;
  const overdue = events.filter((e) => daysAway(e.starts_at) < 0);

  return (
    <Card className="flex flex-col gap-3">
      <div className="-mx-6 -mt-6 mb-1 flex items-center justify-between gap-3 border-b border-rule/70 px-6 pb-3 pt-5">
        <h2 className="font-display text-lg font-semibold">מועדים</h2>
        {!adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="text-sm font-semibold text-brand underline underline-offset-2"
          >
            הוסף
          </button>
        )}
      </div>

      {overdue.map((e) => (
        <EventRow key={e.id} event={e} onEdit={setEditing} overdue />
      ))}

      {next ? (
        <EventRow event={next} onEdit={setEditing} />
      ) : (
        overdue.length === 0 && (
          <p className="text-sm text-ink-soft">אין מועדים בתיק הזה.</p>
        )
      )}

      {events.length > (next ? 1 : 0) + overdue.length && (
        <p className="text-xs text-muted">
          ועוד {events.length - (next ? 1 : 0) - overdue.length} מאוחרים יותר — ראה ביומן.
        </p>
      )}

      {adding && (
        <EventForm
          matterId={matterId}
          onDone={() => {
            setAdding(false);
            onChanged();
          }}
          onCancel={() => setAdding(false)}
        />
      )}

      {editing && (
        <EventForm
          event={editing}
          onDone={() => {
            setEditing(null);
            onChanged();
          }}
          onCancel={() => setEditing(null)}
        />
      )}
    </Card>
  );
}
