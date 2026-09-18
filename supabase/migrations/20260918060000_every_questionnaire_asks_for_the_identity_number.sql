-- Every questionnaire asks for the identity number.
--
-- It is how a client is told apart from another with the same name, how a
-- questionnaire sent before there was a client finds the right card, and what
-- a power of attorney needs filled in. So it is not the firm's choice to
-- leave out: every form has exactly one question that fills it, that question
-- is required, it is asked of everybody (no condition), and it cannot be
-- removed. Its wording can change; its existence cannot.

/** Required, unconditional and there — kept that way on every write. */
create or replace function public.keep_identity_question()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    -- Removing the form removes its questions with it, and that is allowed:
    -- by the time the cascade reaches here the form is already gone.
    if old.fills = 'national_id'
       and exists (select 1 from public.intake_forms f where f.id = old.form_id) then
      raise exception 'ID_QUESTION_REQUIRED';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' and old.fills = 'national_id' and new.fills is distinct from 'national_id' then
    raise exception 'ID_QUESTION_REQUIRED';
  end if;

  if new.fills = 'national_id' then
    -- Asked of everybody, and always answered.
    new.required := true;
    new.depends_on_question_id := null;
    new.depends_on_value := null;
  end if;
  return new;
end;
$$;

create trigger keep_identity_question
  before insert or update or delete on public.intake_questions
  for each row execute function public.keep_identity_question();

/**
 * A new form starts with the question already in it.
 *
 * Position zero, so it is first and cannot collide with a template's own
 * questions, which are written from one.
 */
create or replace function public.add_identity_question()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.intake_questions (org_id, form_id, position, type, label, help, required, fills)
  values (new.org_id, new.id, 0, 'text', 'מספר תעודת זהות',
          'כולל ספרת הביקורת. מי שאין לו תעודת זהות ישראלית יכול למלא מספר דרכון.',
          true, 'national_id');
  return new;
end;
$$;

create trigger add_identity_question
  after insert on public.intake_forms
  for each row execute function public.add_identity_question();

-- ---------------------------------------------------------------- existing forms

-- One already marked keeps its wording, and becomes required and unconditional.
update public.intake_questions
set required = true, depends_on_question_id = null, depends_on_value = null
where fills = 'national_id';

-- A form without one gets one, first.
insert into public.intake_questions (org_id, form_id, position, type, label, help, required, fills)
select f.org_id, f.id, 0, 'text', 'מספר תעודת זהות',
       'כולל ספרת הביקורת. מי שאין לו תעודת זהות ישראלית יכול למלא מספר דרכון.',
       true, 'national_id'
from public.intake_forms f
where not exists (
  select 1 from public.intake_questions q where q.form_id = f.id and q.fills = 'national_id'
);

do $$
declare
  f uuid;
begin
  for f in select id from public.intake_forms loop
    perform public.tidy_question_order(f);
  end loop;
end;
$$;

-- ---------------------------------------------------------------- submitting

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
  else
    -- A client who already has a card: the number they gave fills it in if the
    -- card had none. A card that already has one keeps it — the firm typed
    -- that from a document, and this was typed on a phone.
    select max(a.value_text) into v_nid
    from public.intake_answers a
    join public.intake_questions q on q.id = a.question_id
    where a.intake_id = intake.id and q.fills = 'national_id';

    if v_nid is not null then
      update public.clients
      set national_id = btrim(v_nid), updated_at = now()
      where id = intake.client_id
        and (national_id is null or btrim(national_id) = '');
    end if;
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

revoke all on function public.keep_identity_question() from public;
revoke all on function public.add_identity_question() from public;
revoke all on function public.submit_intake(text, jsonb) from public;
grant execute on function public.submit_intake(text, jsonb) to anon, authenticated;
