/**
 * Removing a client for good.
 *
 * Until now "delete" meant a deleted_at stamp: the card leaves the list, the
 * matters and the money stay, and an owner can bring it back. That is the
 * right default and it stays the default -- what the screens call deletion is
 * really an archive, and this file does not change it.
 *
 * What was missing is the end of the road. A card opened by mistake, a name
 * typed twice, a person who enquired and never became a case: those sit in the
 * archive forever with no way to be rid of them, and an archive that only ever
 * grows is one nobody opens.
 *
 * The rule this file enforces is narrow on purpose. A client who has a matter
 * or an invoice is never purged, not even an archived or cancelled one. Those
 * rows are the firm's record of work done and money asked for, and the
 * foreign keys already say `on delete restrict` -- without the checks below
 * the caller would get a raw constraint error in English instead of a reason.
 * The check is the same rule, said in a language the screen can repeat.
 */

-- ------------------------------------------------------------ what blocks it

/**
 * Why a client cannot be purged, or null when nothing stands in the way.
 *
 * Counts every matter and invoice row, archived ones included: deleted_at
 * hides a row from the firm, it does not remove it, and the foreign key does
 * not care what is hidden.
 */
create or replace function public.client_purge_blocker(p_client_id uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when exists (select 1 from public.invoices where client_id = p_client_id)
      then 'INVOICE_EXISTS'
    when exists (select 1 from public.matters  where client_id = p_client_id)
      then 'MATTER_EXISTS'
    else null
  end;
$$;

-- ------------------------------------------------------- the files to remove

/**
 * Every stored file that belongs to this client alone.
 *
 * Rows cascade when the client goes; the files behind them do not. The caller
 * removes these from storage first, because a questionnaire upload is often a
 * photograph of an identity card and "deleted for good" has to mean it.
 */
create or replace function public.client_files_for_purge(p_client_id uuid)
returns table (bucket text, storage_path text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select d.bucket, d.storage_path
  from public.documents d
  where d.client_id = p_client_id
    and public.is_org_member(d.org_id);
$$;

-- -------------------------------------------------------------- the deletion

/**
 * Deletes an archived client and everything that hangs off them alone.
 *
 * Owner only, and narrower than restore on purpose: putting a card back is a
 * correction, and this is not reversible by anyone.
 */
create or replace function public.purge_client(p_client_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  row_org uuid;
  blocker text;
begin
  -- `deleted_at is not null` is the archive-before-delete rule, enforced here
  -- rather than trusted to the screen: a live client is never one call away
  -- from being gone.
  select org_id into row_org
  from public.clients
  where id = p_client_id and deleted_at is not null;

  if row_org is null then
    raise exception 'NOT_IN_ARCHIVE';
  end if;

  if not public.has_org_role(row_org, array['owner']::public.org_role[]) then
    raise exception 'FORBIDDEN';
  end if;

  blocker := public.client_purge_blocker(p_client_id);
  if blocker is not null then
    raise exception '%', blocker;
  end if;

  -- The cascades do the rest: questionnaires, contacts and client-level
  -- documents go with it, and a party on someone else's matter that pointed
  -- here is set loose rather than deleted.
  delete from public.clients where id = p_client_id;
end;
$$;

revoke all on function public.client_purge_blocker(uuid)   from public;
revoke all on function public.client_files_for_purge(uuid) from public;
revoke all on function public.purge_client(uuid)           from public;

grant execute on function public.client_purge_blocker(uuid)   to authenticated;
grant execute on function public.client_files_for_purge(uuid) to authenticated;
grant execute on function public.purge_client(uuid)           to authenticated;

-- --------------------------------------------- the archive list says it too

/**
 * The archive, now carrying the reason a row cannot be removed for good.
 *
 * Dropped and recreated rather than replaced: a table function cannot gain a
 * column any other way.
 */
drop function if exists public.list_deleted_clients();

create function public.list_deleted_clients()
returns table (
  id                uuid,
  name              text,
  national_id       text,
  phone             text,
  deleted_at        timestamptz,
  matter_count      integer,
  number_taken      boolean,
  -- Null when the row can be removed for good; otherwise why not.
  purge_blocker     text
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
    ),
    public.client_purge_blocker(c.id)
  from public.clients c
  where c.deleted_at is not null
    and public.has_org_role(c.org_id, array['owner', 'lawyer']::public.org_role[])
  order by c.deleted_at desc;
$$;

revoke all on function public.list_deleted_clients() from public;
grant execute on function public.list_deleted_clients() to authenticated;
