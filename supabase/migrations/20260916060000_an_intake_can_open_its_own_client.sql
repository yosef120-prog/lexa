-- Sending a questionnaire before there is a client, and letting it make one.
--
-- Until now a link could only be sent from a client card, which meant typing a
-- person in by hand before asking them to type themselves in. The details a
-- firm needs to open a card — a name and a number to call — are exactly what
-- the questionnaire asks first. So the link can go out on its own, and when it
-- comes back the client either already exists and is found, or is opened from
-- the answers.
--
-- Two things make that safe rather than merely convenient.
--
-- The questions have to say what they are. Guessing that the question labelled
-- "טלפון" is the client's phone works until a form asks for an employer's
-- phone. A question now declares what it fills — name, phone, identity number,
-- email — and a form without a name and a phone cannot be sent to nobody.
--
-- And a client opened by a questionnaire goes through the conflict check a
-- client opened by hand does. The check is run against the firm's clients and
-- the parties it acts against, and kept, with its results, on the intake —
-- where the firm sees it before it sees the answers.

-- ---------------------------------------------------------------- questions

create type public.client_field as enum ('name', 'phone', 'national_id', 'email');

alter table public.intake_questions
  add column fills public.client_field;

comment on column public.intake_questions.fills is
  'Which detail of the client this answer is. Short text only, so an identity '
  'number keeps its leading zero and a phone number its 0.';

-- The forms that already exist were written before questions could say this.
-- Filled in once from their wording; from here on it is chosen in the builder.
-- Only short text, only unconditional questions, and only the first match per
-- form — a question hidden behind a condition cannot be what opens a client.
with candidates as (
  select q.id, q.form_id, q.position,
         case
           when q.label ilike '%שם מלא%' or q.label ilike '%שם פרטי ומשפחה%' then 'name'
           when q.label ilike '%תעודת זהות%' or q.label ilike '%ת.ז%'
             or q.label ilike '%ת"ז%' or q.label ilike '%ת״ז%' then 'national_id'
           when q.label ilike '%טלפון%' or q.label ilike '%נייד%' then 'phone'
           when q.label ilike '%מייל%' then 'email'
         end as field
  from public.intake_questions q
  where q.type = 'text' and q.depends_on_question_id is null
),
picks as (
  select distinct on (form_id, field) id, field
  from candidates
  where field is not null
  order by form_id, field, position
)
update public.intake_questions t
set fills = p.field::public.client_field
from picks p
where t.id = p.id;

alter table public.intake_questions
  add constraint intake_fills_is_short_text check (fills is null or type = 'text');

create unique index intake_questions_one_per_field
  on public.intake_questions (form_id, fills)
  where fills is not null;

-- ---------------------------------------------------------------- intakes

alter table public.client_intakes
  alter column client_id drop not null,
  -- How the client on this intake was arrived at, for a link sent to nobody:
  -- opened from the answers, or found by identity number, or by phone and name.
  add column client_resolution text
    check (client_resolution in ('created', 'national_id', 'phone')),
  add column conflict_check_id uuid references public.conflict_checks (id) on delete set null;

/**
 * An Israeli phone number reduced to what identifies it.
 *
 * "052-111 1111", "0521111111" and "+972 52 111 1111" are one phone.
 */
create or replace function public.phone_digits(p text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select case when d like '972%' then '0' || substr(d, 4) else d end
  from (select nullif(regexp_replace(coalesce(p, ''), '\D', '', 'g'), '') as d) x;
$$;

/**
 * What an intake may point at.
 *
 * Nothing checked this before: the insert policy asks only that the caller
 * belongs to the intake's firm, so an intake could name another firm's client
 * or form, and the documents that came back would be filed against it. Now the
 * form and the client must be the intake's own.
 *
 * And a link sent to nobody needs a form that can say who answered it.
 */
create or replace function public.check_intake_targets()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (
    select 1 from public.intake_forms f where f.id = new.form_id and f.org_id = new.org_id
  ) then
    raise exception 'NOT_FOUND';
  end if;

  if new.client_id is not null and not exists (
    select 1 from public.clients c where c.id = new.client_id and c.org_id = new.org_id
  ) then
    raise exception 'NOT_FOUND';
  end if;

  if tg_op = 'INSERT' and new.client_id is null then
    if not exists (
         select 1 from public.intake_questions q
         where q.form_id = new.form_id and q.fills = 'name' and q.depends_on_question_id is null
       )
       or not exists (
         select 1 from public.intake_questions q
         where q.form_id = new.form_id and q.fills = 'phone' and q.depends_on_question_id is null
       ) then
      raise exception 'FORM_CANNOT_OPEN_CLIENT';
    end if;
  end if;

  return new;
end;
$$;

create trigger check_targets before insert or update of client_id, form_id, org_id
  on public.client_intakes
  for each row execute function public.check_intake_targets();

-- ---------------------------------------------------------------- opening

drop function if exists public.open_intake(text);

/**
 * What the link shows.
 *
 * Adds what the document filler needs — who sent the link, and what each
 * question fills — and what the page needs: whether this link was sent to
 * nobody, in which case the questions that name the client are required
 * whatever the builder says, because they are how the client is found.
 *
 * Not the client's identity number from the card, though a power of attorney
 * wants it. Everything returned here is readable by whoever holds the link,
 * and links get forwarded; the number reaches the document by the client
 * typing it into the form, which every form that carries such a document asks.
 */
create or replace function public.open_intake(p_token text)
returns table (
  valid              boolean,
  reason             text,
  org_name           text,
  client_name        text,
  form_name          text,
  intro              text,
  questions          jsonb,
  is_return          boolean,
  is_new_client      boolean,
  lawyer_name        text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  intake public.client_intakes;
  again  boolean;
  lead   boolean;
begin
  select * into intake from public.client_intakes where token = p_token;

  if intake.id is null then
    return query select false, 'NOT_FOUND', null::text, null::text, null::text, null::text,
                        null::jsonb, false, false, null::text;
    return;
  end if;
  if intake.revoked_at is not null then
    return query select false, 'REVOKED', null::text, null::text, null::text, null::text,
                        null::jsonb, false, false, null::text;
    return;
  end if;
  if intake.status = 'submitted' then
    return query select false, 'ALREADY_SUBMITTED', null::text, null::text, null::text, null::text,
                        null::jsonb, false, false, null::text;
    return;
  end if;
  if intake.expires_at <= now() then
    return query select false, 'EXPIRED', null::text, null::text, null::text, null::text,
                        null::jsonb, false, false, null::text;
    return;
  end if;

  again := intake.status = 'partial';
  lead := intake.client_id is null;

  if intake.opened_at is null then
    update public.client_intakes
    set opened_at = now(), status = 'opened'
    where id = intake.id;
  end if;

  return query
  select
    true,
    null::text,
    (select o.name from public.organizations o where o.id = intake.org_id),
    (select c.name from public.clients c where c.id = intake.client_id),
    f.name,
    f.intro,
    coalesce(
      (select jsonb_agg(
         jsonb_build_object(
           'id', q.id, 'type', q.type, 'label', q.label,
           'help', q.help, 'body', q.body,
           'required', q.required or (lead and q.fills in ('name', 'phone')),
           'options', q.options,
           'depends_on_question_id', q.depends_on_question_id,
           'depends_on_value', q.depends_on_value,
           'fills', q.fills
         ) order by q.position
       )
       from public.intake_questions q
       where q.form_id = f.id
         and (
           not again
           or exists (
             select 1 from public.intake_answers a
             where a.intake_id = intake.id
               and a.question_id = q.id
               and a.status = 'later'
           )
         )
      ),
      '[]'::jsonb
    ),
    again,
    lead,
    (select p.full_name from public.profiles p where p.id = intake.created_by)
  from public.intake_forms f
  where f.id = intake.form_id;
end;
$$;

-- ---------------------------------------------------------------- submitting

/**
 * Recording what came in, opening the client if there was none, and deciding
 * whether anything is still owed.
 *
 * The order is the point. Answers first, because they are what says who this
 * is. Then the client, found or opened. Then the files — last, because a file
 * belongs on a client card and until the step before there may not have been
 * one to put it on.
 *
 * Finding an existing client, strongest evidence first:
 *   - the same identity number, which is the person;
 *   - otherwise the same phone and the same name together. The phone alone is
 *     not enough — a family shares one — and a firm that finds a husband's
 *     documents on his wife's card has a confidentiality problem, not a
 *     duplicate.
 * Otherwise a new card is opened. Found or opened, blanks on the card are
 * filled from the answers and nothing already on it is overwritten.
 */
create or replace function public.submit_intake(p_token text, p_answers jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  intake    public.client_intakes;
  item      jsonb;
  qid       uuid;
  qtype     public.intake_question_type;
  astatus   public.answer_status;
  f         jsonb;
  signed    boolean := false;
  owed      integer;
  headers   json;

  v_name    text;
  v_phone   text;
  v_nid     text;
  v_email   text;
  v_digits  text;
  v_client  uuid;
  v_how     text;
  v_hits    jsonb;
  v_check   uuid;
begin
  select * into intake from public.client_intakes where token = p_token for update;

  if intake.id is null then
    raise exception 'NOT_FOUND';
  end if;
  if intake.revoked_at is not null then
    raise exception 'REVOKED';
  end if;
  if intake.status = 'submitted' then
    raise exception 'ALREADY_SUBMITTED';
  end if;
  if intake.expires_at <= now() then
    raise exception 'EXPIRED';
  end if;

  -- ---- the answers
  for item in select * from jsonb_array_elements(p_answers)
  loop
    qid := (item ->> 'question_id')::uuid;

    select type into qtype
    from public.intake_questions
    where id = qid and form_id = intake.form_id;

    if qtype is null then
      raise exception 'UNKNOWN_QUESTION';
    end if;

    if qtype = 'signature' then
      signed := true;
    end if;

    astatus := case
      when qtype <> 'file' then null
      when item ->> 'status' in ('later', 'not_applicable') then (item ->> 'status')::public.answer_status
      else 'provided'
    end;

    insert into public.intake_answers
      (org_id, intake_id, question_id, value_text, value_number, value_date, value_json, status)
    values (
      intake.org_id, intake.id, qid,
      nullif(btrim(coalesce(item ->> 'text', '')), ''),
      case when item ->> 'number' is null then null else (item ->> 'number')::numeric end,
      case when item ->> 'date'   is null then null else (item ->> 'date')::date end,
      item -> 'json',
      astatus
    )
    on conflict (intake_id, question_id) do update
    set value_text = excluded.value_text,
        value_number = excluded.value_number,
        value_date = excluded.value_date,
        value_json = excluded.value_json,
        status = excluded.status,
        answered_at = now();
  end loop;

  -- ---- the client, for a link that was sent to nobody
  if intake.client_id is null then
    select
      max(a.value_text) filter (where q.fills = 'name'),
      max(a.value_text) filter (where q.fills = 'phone'),
      max(a.value_text) filter (where q.fills = 'national_id'),
      max(a.value_text) filter (where q.fills = 'email')
    into v_name, v_phone, v_nid, v_email
    from public.intake_answers a
    join public.intake_questions q on q.id = a.question_id
    where a.intake_id = intake.id and q.fills is not null;

    if v_name is null or public.phone_digits(v_phone) is null then
      raise exception 'MISSING_CLIENT_DETAILS';
    end if;

    v_digits := nullif(regexp_replace(coalesce(v_nid, ''), '\D', '', 'g'), '');

    -- The conflict check, run before anything is opened so it cannot find the
    -- card it is about to create, and kept whatever it finds.
    with hits as (
      select c.id, c.name, c.national_id,
             case when v_digits is not null and c.national_id_digits = v_digits
                  then 'national_id' else 'name' end as matched_on,
             'client'::text as source,
             null::integer as matter_ref,
             null::text as matter_name
      from public.clients c
      where c.org_id = intake.org_id and c.deleted_at is null
        and ((v_digits is not null and c.national_id_digits = v_digits)
          or c.name ilike '%' || btrim(v_name) || '%')

      union all

      select p.id, p.name, p.national_id,
             case when v_digits is not null and p.national_id_digits = v_digits
                  then 'national_id' else 'name' end,
             'party_' || p.side::text,
             m.ref_no,
             m.name
      from public.matter_parties p
      join public.matters m on m.id = p.matter_id and m.deleted_at is null
      where p.org_id = intake.org_id
        and ((v_digits is not null and p.national_id_digits = v_digits)
          or p.name ilike '%' || btrim(v_name) || '%')
    )
    select coalesce(jsonb_agg(to_jsonb(hits)), '[]'::jsonb) into v_hits from hits;

    insert into public.conflict_checks
      (org_id, performed_by, query_name, query_national_id, hit_count, results)
    values
      (intake.org_id, null, btrim(v_name), v_digits, jsonb_array_length(v_hits), v_hits)
    returning id into v_check;

    if v_digits is not null then
      select c.id into v_client
      from public.clients c
      where c.org_id = intake.org_id and c.deleted_at is null
        and c.national_id_digits = v_digits
      order by c.created_at
      limit 1;
      if v_client is not null then
        v_how := 'national_id';
      end if;
    end if;

    if v_client is null then
      select c.id into v_client
      from public.clients c
      where c.org_id = intake.org_id and c.deleted_at is null
        and public.phone_digits(c.phone) = public.phone_digits(v_phone)
        and regexp_replace(public.hebrew_fold(btrim(c.name)), '\s+', ' ', 'g')
          = regexp_replace(public.hebrew_fold(btrim(v_name)), '\s+', ' ', 'g')
      order by c.created_at
      limit 1;
      if v_client is not null then
        v_how := 'phone';
      end if;
    end if;

    if v_client is null then
      insert into public.clients (org_id, kind, name, national_id, phone, email, created_by)
      values (intake.org_id, 'individual', btrim(v_name), btrim(v_nid), btrim(v_phone),
              nullif(btrim(coalesce(v_email, '')), ''), intake.created_by)
      returning id into v_client;
      v_how := 'created';
    else
      update public.clients
      set national_id = coalesce(national_id, nullif(btrim(coalesce(v_nid, '')), '')),
          phone       = coalesce(phone, btrim(v_phone)),
          email       = coalesce(email, nullif(btrim(coalesce(v_email, '')), '')),
          updated_at  = now()
      where id = v_client;
    end if;

    update public.client_intakes
    set client_id = v_client, client_resolution = v_how, conflict_check_id = v_check
    where id = intake.id;

    intake.client_id := v_client;
  end if;

  -- ---- the files, now that there is a card to put them on
  for item in select * from jsonb_array_elements(p_answers)
  loop
    qid := (item ->> 'question_id')::uuid;
    select type into qtype from public.intake_questions where id = qid and form_id = intake.form_id;

    if qtype in ('file', 'signature') and jsonb_typeof(item -> 'json') = 'array' then
      for f in select * from jsonb_array_elements(item -> 'json')
      loop
        if split_part(f ->> 'path', '/', 1) <> p_token then
          raise exception 'FILE_OUTSIDE_INTAKE';
        end if;

        insert into public.documents
          (org_id, client_id, intake_id, bucket, storage_path, filename, mime, size_bytes,
           uploaded_by)
        select
          intake.org_id, intake.client_id, intake.id, 'intake-uploads',
          f ->> 'path',
          coalesce(nullif(btrim(f ->> 'filename'), ''), 'קובץ מהשאלון'),
          f ->> 'mime',
          case when f ->> 'size' is null then null else (f ->> 'size')::bigint end,
          null
        where not exists (
          select 1 from public.documents d where d.storage_path = f ->> 'path'
        );
      end loop;
    end if;
  end loop;

  select count(*) into owed
  from public.intake_answers
  where intake_id = intake.id and status = 'later';

  headers := nullif(current_setting('request.headers', true), '')::json;

  update public.client_intakes
  set status = case
        when owed > 0 then 'partial'::public.intake_status
        else 'submitted'::public.intake_status
      end,
      submitted_at = case when owed > 0 then null else now() end,
      signed_at = case when signed then now() else signed_at end,
      signed_ip = case
        when signed then split_part(coalesce(headers ->> 'x-forwarded-for', ''), ',', 1)
        else signed_ip
      end,
      signed_agent = case when signed then headers ->> 'user-agent' else signed_agent end
  where id = intake.id;
end;
$$;

revoke all on function public.open_intake(text) from public;
revoke all on function public.submit_intake(text, jsonb) from public;
revoke all on function public.phone_digits(text) from public;

grant execute on function public.open_intake(text) to anon, authenticated;
grant execute on function public.submit_intake(text, jsonb) to anon, authenticated;
grant execute on function public.phone_digits(text) to authenticated;
