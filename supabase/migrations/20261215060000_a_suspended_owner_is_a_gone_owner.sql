/**
 * The third way out of the last owner's seat.
 *
 * keep_one_owner already stops the only owner from demoting themselves and
 * from deleting their own membership. It counts active owners, which is the
 * right thing to count: has_org_role -- the function every owner-only policy
 * in this schema goes through -- requires status = 'active'.
 *
 * But the rule only ever looked at `role`. An update that left the role alone
 * returned early, and `status` is part of the same row. So setting the only
 * owner to 'suspended' walked straight past the guard: the card still reads
 * "בעלים", and nothing in the firm answers to an owner any more. Settings,
 * invitations, the audit trail and member management all close at once, and
 * no screen inside the product can reopen them -- the one role that could is
 * the one that just stopped counting.
 *
 * No screen offers suspension today, which is why this went unnoticed; the
 * API behind them does, and the grant is the same one the role dropdown uses.
 * A rule that holds only while the UI happens not to ask is not a rule.
 *
 * So the guard now protects the seat rather than the word: an active owner's
 * row may not stop being an active owner's row while it is the last one.
 */
create or replace function public.keep_one_owner()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  org    uuid;
  owners integer;
begin
  org := old.org_id;

  -- Only a seat that currently counts can be taken away. A row that was not
  -- an active owner leaves the firm's owner count exactly as it found it.
  if old.role is distinct from 'owner' or old.status is distinct from 'active' then
    return coalesce(new, old);
  end if;

  -- An update that leaves the seat an active owner's seat takes nothing away,
  -- whatever else on the row it changed.
  if tg_op = 'UPDATE' and new.role = 'owner' and new.status = 'active' then
    return new;
  end if;

  -- Every other active owner. This row is excluded on purpose: it is the one
  -- about to stop counting, so the question is who would be left without it.
  select count(*) into owners
  from public.org_members
  where org_id = org
    and role = 'owner'
    and status = 'active'
    and user_id <> old.user_id;

  if owners < 1 then
    raise exception 'LAST_OWNER';
  end if;

  return coalesce(new, old);
end;
$$;
