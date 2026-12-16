/**
 * The VAT rate stops being a number in the source.
 *
 * create_invoice_from_unbilled has taken p_vat_rate since the day it was
 * written, invoices store the rate they were issued at, and the panel prints
 * it back. Every layer was ready for a rate that changes. The one place that
 * decided it was the button, which passed a literal 18.
 *
 * So the rate a firm charges today lives on the firm. Israeli VAT moved to
 * 18% in January 2025 and has moved before; when it moves again this is a
 * field an owner edits, not a release. Invoices already issued are untouched:
 * each keeps the rate it was issued at, which is what a document has to do.
 *
 * Owner-only, like the firm's name: organizations_owner_update already says
 * so, and this column inherits it.
 */
alter table public.organizations
  add column vat_rate numeric(5, 2) not null default 18
  check (vat_rate >= 0 and vat_rate <= 100);

comment on column public.organizations.vat_rate is
  'The rate new payment demands are issued at. Issued invoices keep their own '
  'vat_rate and never follow this one.';

-- ------------------------------------------------- the rate comes from the firm

/**
 * Same function, one literal fewer.
 *
 * It defaulted to 18 and the button passed 18, so the rate was written in two
 * places and owned by neither. Now the default is null and means "ask the
 * firm", which is the column added above. An explicit rate still wins, for the
 * one-off that needs it.
 */
create or replace function public.create_invoice_from_unbilled(
  p_matter_id uuid,
  p_vat_rate  numeric default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m           public.matters;
  rate_used   numeric(5, 2);
  new_invoice uuid;
  line        record;
  seat        integer := 0;
  running     numeric(12, 2) := 0;
  vat_amount  numeric(12, 2);
begin
  select * into m from public.matters where id = p_matter_id and deleted_at is null;
  if m.id is null then
    raise exception 'MATTER_NOT_FOUND';
  end if;
  if not public.has_org_role(m.org_id, array['owner', 'lawyer']::public.org_role[]) then
    raise exception 'FORBIDDEN';
  end if;

  -- Priced work only. Time recorded without a rate is real work, but nobody can
  -- say what it is worth, and guessing on an invoice is the wrong kind of help.
  if not exists (
    select 1 from public.time_entries
    where matter_id = p_matter_id and deleted_at is null
      and invoice_id is null and billable and rate is not null
  ) then
    raise exception 'NOTHING_TO_BILL';
  end if;

  -- The caller may still name a rate -- a one-off at a different rate stays
  -- possible -- but when it says nothing the firm's own rate decides, read
  -- here rather than passed in, so there is one place it can come from.
  select o.vat_rate into rate_used
  from public.organizations o where o.id = m.org_id;
  rate_used := coalesce(p_vat_rate, rate_used, 18);

  insert into public.invoices (org_id, client_id, matter_id, vat_rate)
  values (m.org_id, m.client_id, m.id, rate_used)
  returning id into new_invoice;

  for line in
    select id, description, minutes, rate, started_at
    from public.time_entries
    where matter_id = p_matter_id and deleted_at is null
      and invoice_id is null and billable and rate is not null
    order by started_at
  loop
    seat := seat + 1;
    insert into public.invoice_lines
      (org_id, invoice_id, time_entry_id, description, quantity, unit_price, amount, position)
    values (
      m.org_id, new_invoice, line.id,
      coalesce(nullif(btrim(line.description), ''), 'עבודה בתיק') ||
        ' · ' || to_char(line.started_at, 'DD/MM/YYYY'),
      round(line.minutes / 60.0, 2),
      line.rate,
      round((line.minutes / 60.0) * line.rate, 2),
      seat
    );
    running := running + round((line.minutes / 60.0) * line.rate, 2);
  end loop;

  -- Claimed once the lines exist, so a failure above leaves the time free to be
  -- billed again rather than stranded.
  update public.time_entries
  set invoice_id = new_invoice
  where matter_id = p_matter_id and deleted_at is null
    and invoice_id is null and billable and rate is not null;

  vat_amount := round(running * rate_used / 100, 2);

  update public.invoices
  set subtotal = running, vat = vat_amount, total = running + vat_amount,
      updated_at = now()
  where id = new_invoice;

  insert into public.matter_activity
    (org_id, matter_id, kind, actor_user_id, body, ref_table, ref_id)
  values (m.org_id, m.id, 'charge', auth.uid(),
          'דרישת תשלום על ' || to_char(running + vat_amount, 'FM999999990.00') || ' ₪',
          'invoices', new_invoice);

  return new_invoice;
end;
$$;
