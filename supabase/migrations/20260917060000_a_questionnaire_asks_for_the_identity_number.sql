-- Asking for the identity number, so a questionnaire finds the right client.
--
-- A questionnaire sent before there is a client now has to ask for the
-- identity number as well as the name and phone. The number is the strongest
-- evidence of who somebody is; without it the only way to find an existing
-- card is a phone and a name, which a family can share.
--
-- Three things change:
--   - a form can go out to nobody only if it asks for all three, and the
--     identity number is required on such a link whatever the builder says;
--   - an identity number is matched only when it is a real one (the check
--     digit holds), and a card holding 12345678 is found by 012345678;
--   - a phone and a name no longer match a card whose identity number differs
--     from the one given. Before, a father and son sharing both were merged.

/** Digits comparable across the ways one number gets written. */
create or replace function public.id_key(p text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p is null or p = '' then null
    -- Padded only when that cannot change the number: lpad truncates.
    when length(p) <= 9 then lpad(p, 9, '0')
    else p
  end;
$$;

/**
 * The identity number as nine digits, or null if it is not one.
 *
 * Nothing but digits, spaces and hyphens: "דרכון 12345678" has eight digits
 * in it and a one-in-ten chance of passing the check by accident.
 */
create or replace function public.israeli_id(p text)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v   text;
  sum integer := 0;
  d   integer;
begin
  if p is null then
    return null;
  end if;
  v := regexp_replace(p, '[\s-]', '', 'g');
  if v !~ '^[0-9]{5,9}$' then
    return null;
  end if;
  v := lpad(v, 9, '0');
  if v = '000000000' then
    return null;
  end if;
  for i in 1..9 loop
    d := substr(v, i, 1)::integer * (case when i % 2 = 1 then 1 else 2 end);
    sum := sum + case when d > 9 then d - 9 else d end;
  end loop;
  return case when sum % 10 = 0 then v else null end;
end;
$$;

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
       )
       or not exists (
         select 1 from public.intake_questions q
         where q.form_id = new.form_id and q.fills = 'national_id' and q.depends_on_question_id is null
       ) then
      raise exception 'FORM_CANNOT_OPEN_CLIENT';
    end if;
  end if;

  return new;
end;
$$;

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
           'required', q.required or (lead and q.fills in ('name', 'phone', 'national_id')),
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
  v_idnum   text;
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

    if v_name is null or public.phone_digits(v_phone) is null or v_nid is null then
      raise exception 'MISSING_CLIENT_DETAILS';
    end if;

    v_digits := nullif(regexp_replace(coalesce(v_nid, ''), '\D', '', 'g'), '');
    -- Only a real Israeli identity number is evidence of who somebody is. A
    -- passport number is kept on the card but not matched on: its digits alone
    -- could be anybody's identity number.
    v_idnum := public.israeli_id(v_nid);

    -- The conflict check, run before anything is opened so it cannot find the
    -- card it is about to create, and kept whatever it finds.
    with hits as (
      select c.id, c.name, c.national_id,
             case when v_digits is not null and public.id_key(c.national_id_digits) = public.id_key(v_digits)
                  then 'national_id' else 'name' end as matched_on,
             'client'::text as source,
             null::integer as matter_ref,
             null::text as matter_name
      from public.clients c
      where c.org_id = intake.org_id and c.deleted_at is null
        and ((v_digits is not null and public.id_key(c.national_id_digits) = public.id_key(v_digits))
          or c.name ilike '%' || btrim(v_name) || '%')

      union all

      select p.id, p.name, p.national_id,
             case when v_digits is not null and public.id_key(p.national_id_digits) = public.id_key(v_digits)
                  then 'national_id' else 'name' end,
             'party_' || p.side::text,
             m.ref_no,
             m.name
      from public.matter_parties p
      join public.matters m on m.id = p.matter_id and m.deleted_at is null
      where p.org_id = intake.org_id
        and ((v_digits is not null and public.id_key(p.national_id_digits) = public.id_key(v_digits))
          or p.name ilike '%' || btrim(v_name) || '%')
    )
    select coalesce(jsonb_agg(to_jsonb(hits)), '[]'::jsonb) into v_hits from hits;

    insert into public.conflict_checks
      (org_id, performed_by, query_name, query_national_id, hit_count, results)
    values
      (intake.org_id, null, btrim(v_name), v_digits, jsonb_array_length(v_hits), v_hits)
    returning id into v_check;

    if v_idnum is not null then
      select c.id into v_client
      from public.clients c
      where c.org_id = intake.org_id and c.deleted_at is null
        and public.id_key(c.national_id_digits) = public.id_key(v_digits)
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
        -- A father and a son with one name and one phone are two people, and
        -- their identity numbers say so.
        and (v_idnum is null or c.national_id_digits is null)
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

revoke all on function public.id_key(text) from public;
revoke all on function public.israeli_id(text) from public;
revoke all on function public.open_intake(text) from public;
revoke all on function public.submit_intake(text, jsonb) from public;

grant execute on function public.id_key(text) to authenticated;
grant execute on function public.israeli_id(text) to authenticated;
grant execute on function public.open_intake(text) to anon, authenticated;
grant execute on function public.submit_intake(text, jsonb) to anon, authenticated;
