-- When the number on the questionnaire is not the number on the card.
--
-- A client card carries an identity number the firm typed from a document.
-- The questionnaire now asks the client for theirs. When the two differ, that
-- is not a detail to reconcile silently: either the firm is about to file
-- documents against the wrong person, or somebody else filled the form in, or
-- one of the two is a typo. The card is left exactly as it was, the number
-- that came in is recorded, and the firm is told.

alter table public.client_intakes
  add column if not exists id_mismatch text;

comment on column public.client_intakes.id_mismatch is
  'The identity number the client gave, when it differs from the one on their card. Null when they agree.';

/**
 * An identity number as something to compare.
 *
 * A passport, or anything else written partly in words, is compared whole:
 * "דרכון 1234" must never equal the identity number 1234. A plain number is
 * compared by its padded digits, so 12345678 and 012345678 are one number.
 */
create or replace function public.id_mark(p text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p is null or btrim(p) = '' then null
    when btrim(p) ~ '[^0-9 -]' then lower(regexp_replace(btrim(p), '\s+', ' ', 'g'))
    else public.id_key(nullif(regexp_replace(p, '\D', '', 'g'), ''))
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
  v_card    text;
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
    -- A client who already has a card. The number they gave fills it in if the
    -- card had none; a card that already has one keeps it, because the firm
    -- typed that from a document and this was typed on a phone.
    select max(a.value_text) into v_nid
    from public.intake_answers a
    join public.intake_questions q on q.id = a.question_id
    where a.intake_id = intake.id and q.fills = 'national_id';
    v_nid := nullif(btrim(coalesce(v_nid, '')), '');

    if v_nid is not null then
      select national_id into v_card from public.clients where id = intake.client_id;

      if v_card is null or btrim(v_card) = '' then
        update public.clients
        set national_id = v_nid, updated_at = now()
        where id = intake.client_id;
      elsif public.id_mark(v_card) is distinct from public.id_mark(v_nid) then
        -- Two different numbers for one card. Either the firm is holding a
        -- document for the wrong person, or somebody else filled this in, or
        -- one of the two is a typo — and the firm has to be the one to say
        -- which. Recorded rather than resolved, and the card is left alone.
        update public.client_intakes set id_mismatch = v_nid where id = intake.id;
      end if;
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

revoke all on function public.id_mark(text) from public;
revoke all on function public.submit_intake(text, jsonb) from public;
grant execute on function public.id_mark(text) to authenticated;
grant execute on function public.submit_intake(text, jsonb) to anon, authenticated;
