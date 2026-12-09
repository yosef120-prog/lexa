-- Undo for a deleted client.
--
-- restore_client has been here since the soft deletes were written, and
-- nothing in the app ever called it: the only way back was somebody with
-- database access. Worse, the confirmation said "הלקוח יירד מהרשימה" as
-- though a list were the only thing involved.
--
-- The listing needs its own function because the whole point of the read
-- policy is that a deleted client is invisible, so a plain select cannot find
-- one. Definer, and scoped to the two roles restore_client itself allows --
-- owner and lawyer, not secretary -- so nobody is shown a button that would
-- answer FORBIDDEN.

create or replace function public.list_deleted_clients()
returns table (
  id                uuid,
  name              text,
  national_id       text,
  phone             text,
  deleted_at        timestamptz,
  -- What is still hanging off them. A closed matter survives the delete and
  -- shows in the list with no client name against it.
  matter_count      integer,
  -- Somebody live already holds this identity number. Restoring would leave
  -- two cards the questionnaire matching cannot tell apart, so the screen says
  -- so before the click rather than after.
  number_taken      boolean
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    c.id, c.name, c.national_id, c.phone, c.deleted_at,
    (
      select count(*)::integer from public.matters m
      where m.client_id = c.id and m.deleted_at is null
    ),
    c.national_id_digits is not null and exists (
      select 1 from public.clients other
      where other.org_id = c.org_id
        and other.deleted_at is null
        and other.national_id_digits = c.national_id_digits
    )
  from public.clients c
  where c.deleted_at is not null
    and public.has_org_role(c.org_id, array['owner', 'lawyer']::public.org_role[])
  order by c.deleted_at desc;
$$;

revoke all on function public.list_deleted_clients() from public;
grant execute on function public.list_deleted_clients() to authenticated;
