-- A hearing that happened had no way to be marked as happened.
--
-- The events table knew two things about a date: it exists, or it was
-- cancelled. So yesterday's hearing stayed in "עברו ולא נסגרו" for good, and
-- the red number beside the diary could only ever go up. The one way to clear
-- it was to cancel the event -- which asks for a reason, hides it from the
-- diary and writes a cancellation into the matter's timeline. That says the
-- opposite of what happened.
--
-- So: a third thing. The date was kept, and it is behind us.

alter table public.events add column if not exists settled_at timestamptz;

comment on column public.events.settled_at is
  'When somebody marked this date as dealt with. Not a cancellation: the date '
  'happened. Null means it is still open, which is what the diary and the '
  'overdue count ask about.';

-- Moving a date reopens it. A hearing closed in March and then moved to June
-- is a hearing to attend in June, and a closing that survived the move would
-- hide it from the one screen that had to show it.
--
-- This is the same trigger that carries the reminder across a move, because it
-- is the same fact about a date changing. The reminder half is unchanged.
create or replace function public.keep_reminder_with_event()
returns trigger
language plpgsql
as $$
begin
  if new.starts_at = old.starts_at then
    return new;
  end if;

  -- Untouched by this statement, so it is ours to move. A caller setting
  -- remind_at explicitly in the same update is saying something deliberate,
  -- and that wins.
  if new.remind_at is not distinct from old.remind_at then
    new.remind_at := case
      when old.remind_at is null then null
      else new.starts_at - (old.starts_at - old.remind_at)
    end;
  end if;

  -- The same courtesy, and the same exception: an update that says something
  -- about settled_at itself is obeyed.
  if new.settled_at is not distinct from old.settled_at then
    new.settled_at := null;
  end if;

  return new;
end;
$$;
