-- Deleting a client left their questionnaire link working.
--
-- soft_delete_client marked the client row and stopped there. The link in the
-- client's hand kept opening: open_intake answered "valid" and even said their
-- name, submit_intake accepted the answers, and the documents and identity
-- number landed on a card the firm can no longer open. The questionnaires
-- screen showed the row as "הלקוח נמחק" with no way through to anything.
--
-- The guard goes on the column rather than inside soft_delete_client, so it
-- holds for any path that ever marks a client deleted. Every token-facing
-- function already refuses a revoked intake -- opening, submitting, uploading a
-- file, signing -- so revoking is the one lever that closes all four doors.
--
-- A questionnaire already submitted is left alone: those answers are a record
-- of what happened, and "revoked" would say something untrue about them.
--
-- 'partial' is in the list and matters most of the three. It is the state after
-- the form came back with documents still owed, and the storage policy accepts
-- an upload in exactly 'sent', 'opened' and 'partial' -- so a client deleted
-- half way through could still have been putting files into the firm's bucket.

create or replace function public.close_intakes_of_deleted_client()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.client_intakes
  set status     = 'revoked',
      revoked_at = now()
  where client_id = new.id
    and revoked_at is null
    and status in ('sent', 'opened', 'partial');
  return new;
end;
$$;

drop trigger if exists close_open_intakes on public.clients;

create trigger close_open_intakes
  after update of deleted_at on public.clients
  for each row
  when (new.deleted_at is not null and old.deleted_at is null)
  execute function public.close_intakes_of_deleted_client();

-- The links already out there. A client deleted before today may still be
-- holding a working one.
update public.client_intakes i
set status     = 'revoked',
    revoked_at = now()
where i.revoked_at is null
  and i.status in ('sent', 'opened', 'partial')
  and exists (
    select 1 from public.clients c
    where c.id = i.client_id and c.deleted_at is not null
  );
