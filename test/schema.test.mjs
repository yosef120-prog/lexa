/**
 * Applies the migrations against a real Postgres (PGlite, in-process) and checks
 * that tenant isolation actually holds — not that the SQL merely parses.
 *
 * The stakes: a hole here shows one firm another firm's privileged files.
 *
 * Supabase supplies auth.uid() from the request JWT. Here it reads a GUC we set
 * per test, which is the same contract from the policies' point of view.
 */
import { PGlite } from "@electric-sql/pglite";
import { ACCEPTED_TYPES } from "../src/lib/intake-files.ts";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const SUPABASE_STUBS = `
  create schema if not exists auth;

  create table auth.users (
    id                 uuid primary key,
    email              text,
    raw_user_meta_data jsonb default '{}'::jsonb
  );

  -- Mirrors Supabase: null when unauthenticated, else the JWT subject.
  create or replace function auth.uid() returns uuid
  language sql stable as $$
    select nullif(current_setting('test.uid', true), '')::uuid;
  $$;

  create role authenticated;
  create role anon;
  -- The role the filing renderer connects as.
  create role service_role;

  -- Supabase grants this, and functions that deliberately run as the caller --
  -- so that RLS applies to them -- need it to call auth.uid() at all. The
  -- security definer ones never noticed, because they run as the owner.
  grant usage on schema auth to authenticated, anon;

  -- Enough of Supabase Storage to exercise the bucket policies. Without it the
  -- migration would have to be skipped here, which would leave the rules
  -- guarding client files as the only ones never tested.
  create schema if not exists storage;

  create table storage.buckets (
    id                 text primary key,
    name               text not null,
    public             boolean default false,
    file_size_limit    bigint,
    allowed_mime_types text[]
  );

  create table storage.objects (
    id        uuid primary key default gen_random_uuid(),
    bucket_id text references storage.buckets (id),
    name      text not null,
    owner     uuid,
    created_at timestamptz default now()
  );
  alter table storage.objects enable row level security;

  -- Supabase's own: the path parts excluding the file name.
  create or replace function storage.foldername(name text) returns text[]
  language plpgsql immutable as $$
  declare
    parts text[] := string_to_array(name, '/');
  begin
    return parts[1:array_length(parts, 1) - 1];
  end;
  $$;

  grant usage on schema storage to authenticated, anon;
  grant select, insert on storage.objects to authenticated;
  grant select on storage.buckets to authenticated;
`;

let failures = 0;
let checks = 0;

function check(label, actual, expected) {
  checks++;
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    console.error(`  FAIL  ${label}\n        expected ${JSON.stringify(expected)}\n        actual   ${JSON.stringify(actual)}`);
  } else {
    console.log(`  ok    ${label}`);
  }
}

const db = new PGlite();

// PGlite dumps its whole bundle into the stack on an unhandled rejection, which
// buries the one line that matters.
process.on("unhandledRejection", (e) => {
  console.error(`\nSQL ERROR: ${e?.message ?? e}`);
  if (e?.hint) console.error(`HINT: ${e.hint}`);
  if (e?.detail) console.error(`DETAIL: ${e.detail}`);
  process.exit(1);
});

// RLS never applies to a superuser, so every tenant query below runs as
// `authenticated` — the role the Supabase client actually connects as.
async function asUser(uid, fn) {
  await db.exec(`set role authenticated; set test.uid = '${uid}';`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; set test.uid = '';`);
  }
}

/**
 * A caller with no session at all — the role PostgREST uses for a request
 * carrying no token. This is what a client holding an intake link actually is,
 * so the intake tests run through here rather than as a member with the
 * checks turned off in their head.
 */
async function asAnon(fn) {
  await db.exec(`set role anon; set test.uid = '';`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role;`);
  }
}

const UID_A = "11111111-1111-1111-1111-111111111111";
const UID_B = "22222222-2222-2222-2222-222222222222";

console.log("\nschema · tenant isolation\n");

await db.exec(SUPABASE_STUBS);

// A real Supabase project hands anon and authenticated privileges on new tables
// before any migration runs. An earlier version of this harness started them
// empty, which made the suite pass while the real database left anon holding 12
// privileges. Start permissive, exactly as the platform does, so the migrations
// have to take the access away rather than merely never granting it.
await db.exec(`
  grant usage on schema public to anon, authenticated;
  alter default privileges in schema public
    grant select, insert, update, delete on tables to anon, authenticated;
`);

const migrationsDir = join(root, "supabase/migrations");
for (const file of (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort()) {
  await db.exec(await readFile(join(migrationsDir, file), "utf8"));
  console.log(`  ok    ${file} applies cleanly`);
}

await db.exec(`
  insert into auth.users (id, email, raw_user_meta_data)
  values ('${UID_A}', 'daniel@example.com', '{"full_name":"דניאל"}'::jsonb),
         ('${UID_B}', 'other@example.com',  '{"full_name":"אחר"}'::jsonb);
`);

// --- the signup trigger -----------------------------------------------------
const profiles = await db.query(`select id, full_name from public.profiles order by email`);
check("signup trigger created a profile per user", profiles.rows.length, 2);
check("profile picked up full_name from metadata", profiles.rows[0].full_name, "דניאל");

// --- creating a firm --------------------------------------------------------
const orgA = await asUser(UID_A, async () => {
  const r = await db.query(`select public.create_organization('משרד דניאל') as id`);
  return r.rows[0].id;
});
const orgB = await asUser(UID_B, async () => {
  const r = await db.query(`select public.create_organization('משרד אחר') as id`);
  return r.rows[0].id;
});
check("create_organization returned two distinct firms", orgA !== orgB, true);

const ownerRow = await db.query(
  `select role::text, status::text from public.org_members where org_id = '${orgA}'`,
);
check("creator became owner, active", ownerRow.rows[0], { role: "owner", status: "active" });

// --- isolation --------------------------------------------------------------
const aSeesOrgs = await asUser(UID_A, async () =>
  (await db.query(`select id from public.organizations`)).rows.map((r) => r.id),
);
check("user A sees only their own firm", aSeesOrgs, [orgA]);

const bSeesOrgs = await asUser(UID_B, async () =>
  (await db.query(`select id from public.organizations`)).rows.map((r) => r.id),
);
check("user B sees only their own firm", bSeesOrgs, [orgB]);

const aSeesMembers = await asUser(UID_A, async () =>
  (await db.query(`select org_id from public.org_members`)).rows.map((r) => r.org_id),
);
check("membership rows are firm-scoped too", aSeesMembers, [orgA]);

// --- a stranger may not rename another firm ---------------------------------
const renamed = await asUser(UID_B, async () => {
  const r = await db.query(`update public.organizations set name = 'נחטף' where id = '${orgA}' returning id`);
  return r.rows.length;
});
check("user B cannot rename user A's firm", renamed, 0);

// --- profiles: colleagues visible, strangers not ----------------------------
const aSeesProfiles = await asUser(UID_A, async () =>
  (await db.query(`select id from public.profiles`)).rows.map((r) => r.id),
);
check("user A sees only their own profile (no colleagues yet)", aSeesProfiles, [UID_A]);

// --- audit log --------------------------------------------------------------
const auditA = await asUser(UID_A, async () =>
  (await db.query(`select entity, action from public.audit_log order by id`)).rows,
);
check("owner sees their firm's audit trail", auditA.length > 0, true);
// Regression: organizations rows key the tenant by id, not org_id. Before the
// fallback in write_audit(), this row was written with a null org_id and no
// policy could ever match it — firm-level changes vanished from the trail.
check("firm creation itself was audited and is visible", auditA[0], {
  entity: "organizations",
  action: "insert",
});

const auditB = await asUser(UID_B, async () =>
  (await db.query(`select id from public.audit_log where org_id = '${orgA}'`)).rows.length,
);
check("user B cannot read user A's audit trail", auditB, 0);

// The whole point of an audit log: nobody edits it, owners included.
let auditWriteBlocked = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`update public.audit_log set action = 'tampered' where org_id = '${orgA}'`);
  });
} catch {
  auditWriteBlocked = true;
}
check("audit rows cannot be edited, even by the owner", auditWriteBlocked, true);

let auditDeleteBlocked = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`delete from public.audit_log where org_id = '${orgA}'`);
  });
} catch {
  auditDeleteBlocked = true;
}
check("audit rows cannot be deleted, even by the owner", auditDeleteBlocked, true);

// --- anonymous callers ------------------------------------------------------
let anonBlocked = false;
try {
  await db.exec(`set role authenticated; set test.uid = '';`);
  await db.query(`select public.create_organization('בלי התחברות')`);
} catch (e) {
  anonBlocked = /AUTH_REQUIRED/.test(String(e.message));
} finally {
  await db.exec(`reset role; set test.uid = '';`);
}
check("create_organization refuses an unauthenticated caller", anonBlocked, true);

// --- anonymous role reaches nothing -----------------------------------------
// With auto-expose off and no grant to anon, a logged-out caller must not even
// get as far as RLS. Checked per table so a stray future grant is caught here.
for (const table of ["organizations", "org_members", "profiles", "audit_log"]) {
  let denied = false;
  try {
    await db.exec("set role anon;");
    await db.query(`select 1 from public.${table} limit 1`);
  } catch (e) {
    denied = /permission denied/i.test(String(e.message));
  } finally {
    await db.exec("reset role;");
  }
  check(`anon has no access to ${table}`, denied, true);
}

// --- clients and the conflict search ----------------------------------------
const clientA = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into public.clients (org_id, name, national_id, created_by)
    values ('${orgA}', 'יוסף חיים כהן', '03-1234567', '${UID_A}')
    returning id
  `);
  return r.rows[0].id;
});
check("a client can be opened", typeof clientA, "string");

await asUser(UID_B, async () => {
  await db.query(`
    insert into public.clients (org_id, name, national_id, created_by)
    values ('${orgB}', 'לקוח של משרד אחר', '031234567', '${UID_B}')
  `);
});

const bSeesClients = await asUser(UID_B, async () =>
  (await db.query(`select name from public.clients`)).rows.map((r) => r.name),
);
check("clients are firm-scoped", bSeesClients, [{ name: "לקוח של משרד אחר" }].map((r) => r.name));

// The identifier is stored as typed but matched on digits, so the hyphens a
// person happens to include must not decide whether a conflict is found.
const byId = await asUser(UID_A, async () =>
  (await db.query(`select * from public.run_conflict_check(null, '031234567')`)).rows,
);
check("an identifier matches despite different punctuation", byId.length, 1);
check("and reports why it matched", byId[0]?.matched_on, "national_id");

const byName = await asUser(UID_A, async () =>
  (await db.query(`select * from public.run_conflict_check('כהן', null)`)).rows,
);
check("a partial name matches", byName.length, 1);

// The sharpest failure this feature could have: telling a lawyer they are clear
// because the match sat in someone else's firm, or worse, showing it to them.
const across = await asUser(UID_B, async () =>
  (await db.query(`select * from public.run_conflict_check(null, '031234567')`)).rows,
);
check("a conflict search never reaches another firm", across.map((r) => r.match_name), [
  "לקוח של משרד אחר",
]);

const emptySearch = await asUser(UID_A, async () =>
  (await db.query(`select * from public.run_conflict_check('שם שאינו קיים', null)`)).rows,
);
check("a search with no match returns nothing", emptySearch.length, 0);

// A check that found nothing is the one most worth being able to prove later.
const recorded = await asUser(UID_A, async () =>
  (await db.query(`select query_name, hit_count from public.conflict_checks order by created_at`)).rows,
);
check("every search was recorded, misses included", recorded.length, 3);
check("including the one that found nothing", recorded[2], {
  query_name: "שם שאינו קיים",
  hit_count: 0,
});

const bSeesChecks = await asUser(UID_B, async () =>
  (await db.query(`select id from public.conflict_checks`)).rows.length,
);
check("conflict records are firm-scoped too", bSeesChecks, 1);

// --- matters ----------------------------------------------------------------
const matterA1 = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into public.matters (org_id, client_id, name, practice_area, created_by)
    values ('${orgA}', '${clientA}', 'תביעת נזיקין', 'נזיקין', '${UID_A}')
    returning id, ref_no, status::text
  `);
  return r.rows[0];
});
check("a matter opens with three fields", matterA1.status, "open");
check("the first matter in a firm is numbered 1", matterA1.ref_no, 1);

const matterA2 = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into public.matters (org_id, client_id, name, created_by)
    values ('${orgA}', '${clientA}', 'עסקת מכר דירה', '${UID_A}')
    returning id, ref_no
  `);
  return r.rows[0];
});
const matterA2Id = matterA2.id;
check("numbering advances within the firm", matterA2.ref_no, 2);

// Each firm counts from one, so a reference is short and never collides with
// another firm's.
const clientB = await asUser(UID_B, async () => {
  const r = await db.query(`
    insert into public.clients (org_id, name, created_by)
    values ('${orgB}', 'לקוח ב', '${UID_B}') returning id
  `);
  return r.rows[0].id;
});
const matterB1 = await asUser(UID_B, async () => {
  const r = await db.query(`
    insert into public.matters (org_id, client_id, name, created_by)
    values ('${orgB}', '${clientB}', 'תיק של משרד אחר', '${UID_B}') returning ref_no
  `);
  return r.rows[0].ref_no;
});
check("the other firm also starts at 1", matterB1, 1);

const aSeesMatters = await asUser(UID_A, async () =>
  (await db.query(`select name from public.matters order by ref_no`)).rows.map((r) => r.name),
);
check("matters are firm-scoped", aSeesMatters, ["תביעת נזיקין", "עסקת מכר דירה"]);

// A closed matter with no closing date is a state no screen should have to
// interpret, so the database refuses it.
let closedWithoutDate = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`update public.matters set status = 'closed' where id = '${matterA1.id}'`);
  });
} catch {
  closedWithoutDate = true;
}
check("a matter cannot be closed without a closing date", closedWithoutDate, true);

const closedOk = await asUser(UID_A, async () => {
  const r = await db.query(`
    update public.matters set status = 'closed', closed_at = now()
    where id = '${matterA1.id}' returning status::text
  `);
  return r.rows[0]?.status;
});
check("closing with a date is accepted", closedOk, "closed");

// --- the timeline -----------------------------------------------------------
const feedAfterOpening = await asUser(UID_A, async () =>
  (await db.query(`
    select kind::text, body from public.matter_activity
    where matter_id = '${matterA1.id}' order by occurred_at
  `)).rows,
);
check("opening a matter starts its timeline", feedAfterOpening.map((r) => r.kind), [
  "matter_opened",
  // matterA1 was closed earlier in this file, which the trigger recorded.
  "status_changed",
]);
check("the status change says what changed", feedAfterOpening[1]?.body, "open → closed");

await asUser(UID_A, async () => {
  await db.query(`
    insert into public.matter_activity (org_id, matter_id, kind, actor_user_id, body)
    values ('${orgA}', '${matterA1.id}', 'note', '${UID_A}', 'שוחחתי עם הלקוח')
  `);
});
const withNote = await asUser(UID_A, async () =>
  (await db.query(`select body from public.matter_activity where kind = 'note'`)).rows.length,
);
check("a note lands on the timeline", withNote, 1);

// A note signed with someone else's name would make the whole feed worthless.
let forgedNote = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`
      insert into public.matter_activity (org_id, matter_id, kind, actor_user_id, body)
      values ('${orgA}', '${matterA1.id}', 'note', '${UID_B}', 'לא אני כתבתי')
    `);
  });
} catch {
  forgedNote = true;
}
check("a note cannot be attributed to someone else", forgedNote, true);

// Neither a policy nor a grant allows it, so tidying history afterwards fails
// outright rather than quietly touching nothing.
let feedEditBlocked = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`update public.matter_activity set body = 'שונה' where kind = 'note'`);
  });
} catch {
  feedEditBlocked = true;
}
check("timeline entries cannot be rewritten", feedEditBlocked, true);

let feedDeleteBlocked = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`delete from public.matter_activity where kind = 'note'`);
  });
} catch {
  feedDeleteBlocked = true;
}
check("nor deleted", feedDeleteBlocked, true);

// --- parties, and the conflict search that reads them ------------------------
await asUser(UID_A, async () => {
  await db.query(`
    insert into public.matter_parties (org_id, matter_id, side, name, national_id)
    values ('${orgA}', '${matterA1.id}', 'opposing', 'רות מזרחי', '55-555-5555')
  `);
});

const partyOnFeed = await asUser(UID_A, async () =>
  (await db.query(`
    select body, actor_user_id from public.matter_activity where kind = 'party_added'
  `)).rows[0],
);
check("adding a party shows on the timeline", partyOnFeed?.body, "רות מזרחי");
// The insert above omits created_by, exactly as the app did. The column
// defaults to the caller, so the entry is still signed.
check("and is attributed without the caller saying so", partyOnFeed?.actor_user_id, UID_A);

// The case stage 2 could not catch: the firm already acts against this person.
const againstParty = await asUser(UID_A, async () =>
  (await db.query(`select * from public.run_conflict_check(null, '555555555')`)).rows,
);
check("a conflict search now finds opposing parties", againstParty.length, 1);
check("and says which side they are on", againstParty[0]?.source, "party_opposing");
check("and which matter they appear in", againstParty[0]?.matter_ref, 1);

const partiesAcrossFirms = await asUser(UID_B, async () =>
  (await db.query(`select * from public.run_conflict_check(null, '555555555')`)).rows.length,
);
check("parties stay inside their own firm", partiesAcrossFirms, 0);

// --- documents and their versions -------------------------------------------
const groupId = "aaaaaaaa-0000-0000-0000-000000000001";

const v1 = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into public.documents (org_id, matter_id, storage_path, filename, mime, size_bytes, version_group_id)
    values ('${orgA}', '${matterA1.id}', '${orgA}/${matterA1.id}/a1', 'חוזה מכר.pdf',
            'application/pdf', 120000, '${groupId}')
    returning version_no
  `);
  return r.rows[0].version_no;
});
check("the first upload is version 1", v1, 1);

const v2 = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into public.documents (org_id, matter_id, storage_path, filename, version_group_id)
    values ('${orgA}', '${matterA1.id}', '${orgA}/${matterA1.id}/a2', 'חוזה מכר.pdf', '${groupId}')
    returning version_no
  `);
  return r.rows[0].version_no;
});
check("uploading again makes version 2", v2, 2);

// The point of versions: the earlier bytes are still addressable.
const bothVersions = await asUser(UID_A, async () =>
  (await db.query(`
    select version_no, storage_path from public.documents
    where version_group_id = '${groupId}' order by version_no
  `)).rows.length,
);
check("and version 1 is still there", bothVersions, 2);

const docOnFeed = await asUser(UID_A, async () =>
  (await db.query(`
    select body from public.matter_activity where kind = 'document' order by occurred_at
  `)).rows.map((r) => r.body),
);
check("both uploads reached the timeline", docOnFeed, ["חוזה מכר.pdf", "חוזה מכר.pdf · גרסה 2"]);

check("the scan status says plainly that nothing scanned it", await asUser(UID_A, async () =>
  (await db.query(`select scan_status from public.documents limit 1`)).rows[0].scan_status,
), "not_scanned");

const bSeesDocs = await asUser(UID_B, async () =>
  (await db.query(`select id from public.documents`)).rows.length,
);
check("documents are firm-scoped", bSeesDocs, 0);

// --- the bucket itself -------------------------------------------------------
// The row is only a label; these rules are what actually stand between a firm
// and another firm's files.
const bucket = await db.query(
  `select public, file_size_limit from storage.buckets where id = 'matter-documents'`,
);
check("the bucket is private", bucket.rows[0]?.public, false);

const ownFile = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into storage.objects (bucket_id, name)
    values ('matter-documents', '${orgA}/${matterA1.id}/a3') returning id
  `);
  return r.rows.length;
});
check("a member can write into their own firm's folder", ownFile, 1);

let crossFirmWrite = false;
try {
  await asUser(UID_B, async () => {
    await db.query(`
      insert into storage.objects (bucket_id, name)
      values ('matter-documents', '${orgA}/${matterA1.id}/stolen')
    `);
  });
} catch {
  crossFirmWrite = true;
}
check("but not into another firm's", crossFirmWrite, true);

const crossFirmRead = await asUser(UID_B, async () =>
  (await db.query(`select id from storage.objects where bucket_id = 'matter-documents'`)).rows.length,
);
check("and cannot see another firm's files at all", crossFirmRead, 0);

// --- the diary ---------------------------------------------------------------
const hearing = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into public.events (org_id, matter_id, kind, title, starts_at)
    values ('${orgA}', '${matterA1.id}', 'hearing', 'דיון הוכחות',
            now() + interval '10 days')
    returning id, remind_at, starts_at
  `);
  return r.rows[0];
});
// Nobody entering a hearing date is thinking about when to be reminded.
const gap = new Date(hearing.starts_at) - new Date(hearing.remind_at);
check("a reminder defaults to 24 hours before", gap, 24 * 60 * 60 * 1000);

const chosenReminder = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into public.events (org_id, kind, title, starts_at, remind_at)
    values ('${orgA}', 'deadline', 'הגשת מס שבח',
            now() + interval '30 days', now() + interval '23 days')
    returning remind_at
  `);
  return r.rows[0].remind_at !== null;
});
check("but a chosen one is kept", chosenReminder, true);

// A firm-level entry belongs to nobody's matter, and must not need one.
const firmWide = await asUser(UID_A, async () =>
  (await db.query(`select id from public.events where matter_id is null`)).rows,
);
check("an event can belong to the firm rather than a matter", firmWide.length, 1);
const firmEventId = firmWide[0].id;

const eventOnFeed = await asUser(UID_A, async () =>
  (await db.query(`select body from public.matter_activity where kind = 'event'`)).rows.length,
);
check("a matter's event reaches its timeline", eventOnFeed, 1);
check("and a firm-wide one does not land on any", await asUser(UID_A, async () =>
  (await db.query(`select count(*)::int as n from public.matter_activity where kind='event'`)).rows[0].n,
), 1);

let backwards = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`
      insert into public.events (org_id, kind, title, starts_at, ends_at)
      values ('${orgA}', 'meeting', 'פגישה', now() + interval '2 days', now() + interval '1 day')
    `);
  });
} catch {
  backwards = true;
}
check("an event cannot end before it starts", backwards, true);

const bSeesEvents = await asUser(UID_B, async () =>
  (await db.query(`select id from public.events`)).rows.length,
);
check("the diary is firm-scoped", bSeesEvents, 0);

const UID_DIARY_INTERN = "44444444-4444-4444-4444-444444444444";
await db.exec(`
  insert into auth.users (id, email) values ('${UID_DIARY_INTERN}', 'intern2@example.com');
  insert into public.org_members (org_id, user_id, role, status, joined_at)
  values ('${orgA}', '${UID_DIARY_INTERN}', 'intern', 'active', now());
`);

const internAddedEvent = await asUser(UID_DIARY_INTERN, async () => {
  try {
    const r = await db.query(`
      insert into public.events (org_id, kind, title, starts_at)
      values ('${orgA}', 'meeting', 'של מתמחה', now()) returning id
    `);
    return r.rows.length;
  } catch {
    return 0;
  }
});
check("an intern does not keep the diary", internAddedEvent, 0);

// A hearing that moves takes its warning with it. Before the trigger that does
// this, pushing a hearing back left remind_at on the old date -- so the banner
// opened early and stayed open for the whole gap, which is how a warning
// teaches people to ignore it.
const moved = await asUser(UID_A, async () => {
  const r = await db.query(`
    update public.events set starts_at = now() + interval '40 days'
    where id = '${hearing.id}'
    returning starts_at, remind_at
  `);
  return r.rows[0];
});
check(
  "moving a hearing moves its reminder",
  new Date(moved.starts_at) - new Date(moved.remind_at),
  24 * 60 * 60 * 1000,
);

// Someone who asked to be warned a week out still wants a week when the date
// slips; resetting them all to 24 hours would quietly overrule that.
const keptLead = await asUser(UID_A, async () => {
  await db.query(`
    update public.events set remind_at = starts_at - interval '7 days'
    where id = '${hearing.id}'
  `);
  const r = await db.query(`
    update public.events set starts_at = now() + interval '60 days'
    where id = '${hearing.id}'
    returning starts_at, remind_at
  `);
  return r.rows[0];
});
check(
  "and keeps the lead time that was chosen",
  new Date(keptLead.starts_at) - new Date(keptLead.remind_at),
  7 * 24 * 60 * 60 * 1000,
);

// The timeline should be able to tell a hearing being entered from one being
// pushed back, because to a client those are entirely different news.
const moveLogged = await asUser(UID_A, async () =>
  (await db.query(`
    select count(*)::int as n from public.matter_activity
    where ref_id = '${hearing.id}' and body like '%נדחה%'
  `)).rows[0].n,
);
check("a postponement is written on the matter", moveLogged, 2);

// --- cancelling a diary entry ---
const beforeCancel = await asUser(UID_A, async () =>
  (await db.query(`select count(*)::int as n from public.events where id = '${hearing.id}'`)).rows[0].n,
);
check("the hearing is visible before it is cancelled", beforeCancel, 1);

await asUser(UID_A, async () => {
  await db.query(`select public.cancel_event('${hearing.id}', 'נדחה בהסכמת הצדדים')`);
});

const afterCancel = await asUser(UID_A, async () =>
  (await db.query(`select count(*)::int as n from public.events where id = '${hearing.id}'`)).rows[0].n,
);
check("and gone from the diary afterwards", afterCancel, 0);

// Gone from the diary is not gone from the record. A hearing that vanishes
// without trace is the thing a lawyer cannot have.
const cancelNoted = await asUser(UID_A, async () =>
  (await db.query(`
    select body from public.matter_activity
    where ref_id = '${hearing.id}' and body like 'בוטל%'
  `)).rows[0]?.body,
);
check(
  "but the cancellation stays on the matter",
  cancelNoted?.startsWith("בוטל: דיון הוכחות · "),
  true,
);
check(
  "and carries the reason that was given",
  cancelNoted?.endsWith(" · נדחה בהסכמת הצדדים"),
  true,
);

let cancelTwice = "";
try {
  await asUser(UID_A, async () => {
    await db.query(`select public.cancel_event('${hearing.id}')`);
  });
} catch (e) {
  cancelTwice = e.message;
}
check("cancelling it again says so plainly", cancelTwice.includes("NOT_FOUND"), true);

// The same three roles that may keep the diary may correct it. A secretary who
// can enter a hearing but not remove one they mistyped keeps a second diary on
// paper.
let internCancel = "";
try {
  await asUser(UID_DIARY_INTERN, async () => {
    await db.query(`select public.cancel_event('${firmEventId}')`);
  });
} catch (e) {
  internCancel = e.message;
}
check("an intern cannot cancel one", internCancel.includes("FORBIDDEN"), true);

// --- fee agreements ----------------------------------------------------------
// A colleague, so the one-timer-per-user rule can be shown to be per user
// rather than per firm.
const UID_C_TIMER = "55555555-5555-5555-5555-555555555555";
await db.exec(`
  insert into auth.users (id, email) values ('${UID_C_TIMER}', 'colleague@example.com');
  insert into public.org_members (org_id, user_id, role, status, joined_at)
  values ('${orgA}', '${UID_C_TIMER}', 'intern', 'active', now());
`);

// An hourly agreement with no rate cannot price anything, so it is refused at
// the door rather than found when the first invoice comes out wrong.
let hourlyWithoutRate = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`
      insert into public.fee_agreements (org_id, matter_id, kind)
      values ('${orgA}', '${matterA2Id}', 'hourly')
    `);
  });
} catch {
  hourlyWithoutRate = true;
}
check("an hourly agreement must carry a rate", hourlyWithoutRate, true);

await asUser(UID_A, async () => {
  await db.query(`
    insert into public.fee_agreements (org_id, matter_id, kind, hourly_rate)
    values ('${orgA}', '${matterA2Id}', 'hourly', 600)
  `);
});

// Daniel's own arrangement: a percentage of the deal, with no hourly rate to
// invent.
await asUser(UID_A, async () => {
  await db.query(`
    insert into public.fee_agreements (org_id, matter_id, kind, percent)
    values ('${orgA}', '${matterA1.id}', 'fixed', 1.5)
  `);
});
check("a percentage agreement needs no hourly rate", await asUser(UID_A, async () =>
  (await db.query(`select percent from public.fee_agreements where matter_id='${matterA1.id}'`)).rows[0].percent,
), "1.50");

let secondAgreement = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`
      insert into public.fee_agreements (org_id, matter_id, kind, hourly_rate)
      values ('${orgA}', '${matterA2Id}', 'hourly', 900)
    `);
  });
} catch {
  secondAgreement = true;
}
check("a matter cannot carry two agreements", secondAgreement, true);

// --- the timer ---------------------------------------------------------------
await asUser(UID_A, async () => {
  await db.query(`select public.start_timer('${matterA2Id}', 'ניסוח')`);
});

const running = await asUser(UID_A, async () =>
  (await db.query(`select matter_id from public.active_timers`)).rows.length,
);
check("a timer runs on the server, not in the page", running, 1);

// The brief is explicit about this one.
let secondTimer = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`select public.start_timer('${matterA1.id}')`);
  });
} catch (e) {
  secondTimer = /TIMER_ALREADY_RUNNING/.test(String(e.message));
}
check("a user may only run one timer at a time", secondTimer, true);

// Two people working at once is normal; the constraint is per person.
const internTimer = await asUser(UID_C_TIMER, async () => {
  await db.query(`select public.start_timer('${matterA2Id}')`);
  return (await db.query(`select user_id from public.active_timers`)).rows.length;
});
check("but a colleague can run their own", internTimer, 1);

const entryId = await asUser(UID_A, async () => {
  const r = await db.query(`select public.stop_timer('ניסוח כתב הגנה') as id`);
  return r.rows[0].id;
});

const entry = await asUser(UID_A, async () =>
  (await db.query(`
    select minutes, description, rate::text, invoice_id
    from public.time_entries where id = '${entryId}'
  `)).rows[0],
);
check("stopping it leaves a billable line", entry?.description, "ניסוח כתב הגנה");
// Rounded up, so a four minute call is a minute of work rather than nothing.
check("with at least one minute on it", entry.minutes >= 1, true);
// Copied, not referenced: raising the firm's fees must not reprice old work.
check("and the rate as it stood at the time", entry.rate, "600.00");
check("not yet billed", entry.invoice_id, null);

const timerCleared = await asUser(UID_A, async () =>
  (await db.query(`select user_id from public.active_timers`)).rows.length,
);
check("and the timer is no longer running", timerCleared, 0);

let stopWithoutStart = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`select public.stop_timer('כלום')`);
  });
} catch (e) {
  stopWithoutStart = /NO_TIMER_RUNNING/.test(String(e.message));
}
check("stopping nothing says so", stopWithoutStart, true);

const chargeOnFeed = await asUser(UID_A, async () =>
  (await db.query(`select body from public.matter_activity where kind = 'charge'`)).rows.length,
);
check("the work reached the matter's timeline", chargeOnFeed, 1);

// Hebrew takes the singular for one and drops the numeral: "דקה אחת", never
// "1 דקות". The timer above ran for a moment, so this is the case every
// short call hits.
const chargeBody = await asUser(UID_A, async () =>
  (await db.query(`select body from public.matter_activity where kind = 'charge'`)).rows[0].body,
);
check("and a single minute reads as one", chargeBody, "דקה אחת · ניסוח כתב הגנה");

// --- who may see and touch the money ----------------------------------------
const internSeesFees = await asUser(UID_C_TIMER, async () =>
  (await db.query(`select id from public.fee_agreements`)).rows.length,
);
check("an intern records time but does not see the firm's rates", internSeesFees, 0);

let timeForSomeoneElse = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`
      insert into public.time_entries (org_id, matter_id, user_id, started_at, minutes)
      values ('${orgA}', '${matterA2Id}', '${UID_C_TIMER}', now(), 30)
    `);
  });
} catch {
  timeForSomeoneElse = true;
}
check("time is booked in your own name only", timeForSomeoneElse, true);

// A line on a payment demand has left the building.
await db.exec(`update public.time_entries set invoice_id = gen_random_uuid() where id = '${entryId}'`);
const editedBilled = await asUser(UID_A, async () => {
  const r = await db.query(
    `update public.time_entries set minutes = 999 where id = '${entryId}' returning id`,
  );
  return r.rows.length;
});
check("a billed line can no longer be edited", editedBilled, 0);

// --- filing bundles ----------------------------------------------------------
const bundle = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into public.filing_bundles (org_id, matter_id, title, main_document_id)
    values ('${orgA}', '${matterA1.id}', 'כתב תביעה',
            (select id from public.documents where version_no = 2 limit 1))
    returning id, status::text
  `);
  return r.rows[0];
});
check("a bundle starts as a draft", bundle.status, "draft");

await asUser(UID_A, async () => {
  await db.query(`
    insert into public.filing_bundle_items (org_id, bundle_id, document_id, position)
    values ('${orgA}', '${bundle.id}',
            (select id from public.documents where version_no = 1 limit 1), 1)
  `);
});

// The same exhibit twice is a mistake every time.
let duplicateExhibit = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`
      insert into public.filing_bundle_items (org_id, bundle_id, document_id, position)
      values ('${orgA}', '${bundle.id}',
              (select id from public.documents where version_no = 1 limit 1), 2)
    `);
  });
} catch {
  duplicateExhibit = true;
}
check("the same document cannot be filed twice in one bundle", duplicateExhibit, true);

// Two appendices cannot both be נספח א׳.
let duplicatePosition = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`
      insert into public.filing_bundle_items (org_id, bundle_id, document_id, position)
      values ('${orgA}', '${bundle.id}',
              (select id from public.documents where version_no = 2 limit 1), 1)
    `);
  });
} catch {
  duplicatePosition = true;
}
check("nor can two appendices share a position", duplicatePosition, true);

// A bundle claiming to be ready must have something to hand over.
let readyWithoutFile = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`update public.filing_bundles set status = 'ready' where id = '${bundle.id}'`);
  });
} catch {
  readyWithoutFile = true;
}
check("a bundle cannot be ready without a produced file", readyWithoutFile, true);

let submittedWithoutDate = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`update public.filing_bundles set status = 'submitted' where id = '${bundle.id}'`);
  });
} catch {
  submittedWithoutDate = true;
}
check("nor submitted without saying when", submittedWithoutDate, true);

await asUser(UID_A, async () => {
  await db.query(`
    update public.filing_bundles
    set status = 'submitted', submitted_at = now(), submitted_note = 'אישור נט 12345'
    where id = '${bundle.id}'
  `);
});
const filingOnFeed = await asUser(UID_A, async () =>
  (await db.query(`select body from public.matter_activity where body like 'הוגש:%'`)).rows[0]?.body,
);
check("filing it by hand reaches the timeline", filingOnFeed, "הוגש: כתב תביעה · אישור נט 12345");

const bSeesBundles = await asUser(UID_B, async () =>
  (await db.query(`select id from public.filing_bundles`)).rows.length,
);
check("bundles are firm-scoped", bSeesBundles, 0);

// --- search ------------------------------------------------------------------
const searchAs = (uid, q) =>
  asUser(uid, async () =>
    (await db.query(`select kind, title, ref_no from public.search_firm('${q}')`)).rows,
  );

// A lawyer typing a name does not know which table it lives in.
check("a matter is found by name", (await searchAs(UID_A, "עסקת")).map((r) => r.kind), ["matter"]);
check("a client is found by name", (await searchAs(UID_A, "שרה")).map((r) => r.title), []);
check("a client is found by their own name", (await searchAs(UID_A, "יוסף")).some((r) => r.kind === "client"), true);

// The exact identifier is the surest match there is, so it comes first.
const searchById = await searchAs(UID_A, "03-1234567");
check("an identifier finds the client despite punctuation", searchById[0]?.kind, "client");

// How a firm finds the file someone appears in without being the client.
const asParty = await searchAs(UID_A, "רות");
check("an opposing party is found", asParty[0]?.kind, "party");
check("and points at the matter they appear in", asParty[0]?.ref_no, 1);

// The firm's own reference, which is what people say out loud.
check("a matter is found by its number", (await searchAs(UID_A, "2")).some((r) => r.kind === "matter"), true);

// The whole point of running as the caller rather than as definer.
check("search never crosses into another firm", (await searchAs(UID_B, "עסקת")).length, 0);
// Firm B holds a client with the same identifier. Finding their own is correct;
// what matters is that firm A's client with that number stays invisible.
check("an identifier finds only your own firm's match",
  (await searchAs(UID_B, "03-1234567")).map((r) => r.title), ["לקוח של משרד אחר"]);

// An empty query must return nothing rather than everything.
check("an empty search returns nothing", (await searchAs(UID_A, "   ")).length, 0);

// --- tasks -------------------------------------------------------------------
const taskId = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into public.tasks (org_id, matter_id, title, assignee_user_id, due_date)
    values ('${orgA}', '${matterA1.id}', 'להגיש בקשה לארכה', '${UID_C_TIMER}', current_date + 3)
    returning id, status::text
  `);
  return r.rows[0];
});
check("a task starts open", taskId.status, "open");

const taskOnFeed = await asUser(UID_A, async () =>
  (await db.query(`select body from public.matter_activity where body like 'משימה:%'`)).rows[0]?.body,
);
check("a matter's task reaches its timeline", /להגיש בקשה לארכה/.test(taskOnFeed ?? ""), true);

// A firm-level task belongs to nobody's file and must not need one.
const firmTask = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into public.tasks (org_id, title) values ('${orgA}', 'לחדש ביטוח משרד') returning id
  `);
  return r.rows.length;
});
check("a task can belong to the firm rather than a matter", firmTask, 1);

// A finished task must say when, so no screen has to interpret the gap.
let doneWithoutDate = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`update public.tasks set status = 'done' where id = '${taskId.id}'`);
  });
} catch {
  doneWithoutDate = true;
}
check("a task cannot be done without a completion time", doneWithoutDate, true);

// Being asked to do something and being unable to mark it done is what sends
// people back to a paper list.
const internFinished = await asUser(UID_C_TIMER, async () => {
  const r = await db.query(`
    update public.tasks set status = 'done', completed_at = now(), completed_by = '${UID_C_TIMER}'
    where id = '${taskId.id}' returning id
  `);
  return r.rows.length;
});
check("an intern can finish a task assigned to them", internFinished, 1);

const internCreated = await asUser(UID_C_TIMER, async () => {
  try {
    const r = await db.query(`
      insert into public.tasks (org_id, title) values ('${orgA}', 'של מתמחה') returning id
    `);
    return r.rows.length;
  } catch {
    return 0;
  }
});
check("but cannot create one", internCreated, 0);

const bSeesTasks = await asUser(UID_B, async () =>
  (await db.query(`select id from public.tasks`)).rows.length,
);
check("tasks are firm-scoped", bSeesTasks, 0);

// --- invitations -------------------------------------------------------------
const UID_INVITEE = "66666666-6666-6666-6666-666666666666";
const UID_STRANGER = "77777777-7777-7777-7777-777777777777";
await db.exec(`
  insert into auth.users (id, email) values
    ('${UID_INVITEE}', 'secretary@example.com'),
    ('${UID_STRANGER}', 'stranger@example.com');
`);

const inviteToken = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into public.org_invitations (org_id, email, role)
    values ('${orgA}', 'secretary@example.com', 'secretary')
    returning token
  `);
  return r.rows[0].token;
});
// This string is the only thing between a forwarded message and a seat inside
// a law firm, so it has to be long.
check("the token is long enough to be unguessable", inviteToken.length >= 64, true);

// Only an owner decides who joins.
let internInvited = false;
try {
  await asUser(UID_C_TIMER, async () => {
    await db.query(`
      insert into public.org_invitations (org_id, email, role)
      values ('${orgA}', 'someone@example.com', 'lawyer')
    `);
  });
} catch {
  internInvited = true;
}
check("only an owner can invite", internInvited, true);

// A link that reaches the wrong inbox must be worth nothing.
let wrongAccount = false;
try {
  await asUser(UID_STRANGER, async () => {
    await db.query(`select public.accept_invitation('${inviteToken}')`);
  });
} catch (e) {
  wrongAccount = /INVITE_WRONG_ACCOUNT/.test(String(e.message));
}
check("an invitation cannot be used from another account", wrongAccount, true);

const joinedOrg = await asUser(UID_INVITEE, async () => {
  const r = await db.query(`select public.accept_invitation('${inviteToken}') as org`);
  return r.rows[0].org;
});
check("the invited address joins the firm", joinedOrg, orgA);

const newRole = await db.query(
  `select role::text from public.org_members where user_id = '${UID_INVITEE}'`,
);
check("with the role they were offered", newRole.rows[0]?.role, "secretary");

// A used link must not work twice, or a forwarded message is a second seat.
let reused = false;
try {
  await asUser(UID_INVITEE, async () => {
    await db.query(`select public.accept_invitation('${inviteToken}')`);
  });
} catch (e) {
  reused = /INVITE_ALREADY_USED/.test(String(e.message));
}
check("and cannot be used a second time", reused, true);

// Enough to tell someone whether the link is for them, and nothing that helps
// a stranger who found it.
const peek = await asUser(UID_STRANGER, async () =>
  (await db.query(`select * from public.peek_invitation('${inviteToken}')`)).rows[0],
);
check("a spent invitation previews as invalid", peek?.valid, false);
check("and says why", peek?.reason, "INVITE_ALREADY_USED");

const expiredToken = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into public.org_invitations (org_id, email, role, expires_at)
    values ('${orgA}', 'late@example.com', 'lawyer', now() - interval '1 day')
    returning token
  `);
  return r.rows[0].token;
});
const expiredPeek = await asUser(UID_STRANGER, async () =>
  (await db.query(`select * from public.peek_invitation('${expiredToken}')`)).rows[0],
);
check("an expired invitation says so rather than failing silently", expiredPeek?.reason, "INVITE_EXPIRED");

// Colleagues can now see each other, which the profiles policy promised.
const inviteeSeesColleagues = await asUser(UID_INVITEE, async () =>
  (await db.query(`select id from public.profiles`)).rows.length,
);
check("a new member can see their colleagues' names", inviteeSeesColleagues > 1, true);

const bSeesInvites = await asUser(UID_B, async () =>
  (await db.query(`select id from public.org_invitations`)).rows.length,
);
check("invitations are firm-scoped", bSeesInvites, 0);

// --- payment demands ---------------------------------------------------------
// Two hours at 600, recorded by hand so the arithmetic is checkable.
await asUser(UID_A, async () => {
  await db.query(`
    insert into public.time_entries (org_id, matter_id, user_id, started_at, minutes, description, rate)
    values ('${orgA}', '${matterA2Id}', '${UID_A}', now() - interval '2 hours', 120, 'ישיבת הכנה', 600)
  `);
});

const invoiceId = await asUser(UID_A, async () => {
  const r = await db.query(`select public.create_invoice_from_unbilled('${matterA2Id}') as id`);
  return r.rows[0].id;
});

const invoice = await asUser(UID_A, async () =>
  (await db.query(`
    select number, status::text, vat_rate::text, subtotal::text, vat::text, total::text
    from public.invoices where id = '${invoiceId}'
  `)).rows[0],
);
check("the firm's first demand is numbered 1", invoice.number, 1);
check("it starts as a draft", invoice.status, "draft");
check("and it carries the firm's own VAT rate", invoice.vat_rate, "18.00");

// The rate is the firm's, not the function's. Moving it moves what the NEXT
// demand is issued at and leaves every issued one alone -- a document cannot
// change its own arithmetic after it has gone out.
await asUser(UID_A, async () => {
  await db.query(`update public.organizations set vat_rate = 17 where id = '${orgA}'`);
  await db.query(`
    insert into public.time_entries (org_id, matter_id, user_id, started_at, minutes, description, rate)
    values ('${orgA}', '${matterA2Id}', '${UID_A}', now() - interval '1 hour', 60, 'המשך טיפול', 600)
  `);
});
// Two statements, not one: a function in a WHERE clause is evaluated against
// the scan's own snapshot, so the row it inserts is not there to be found.
const secondDemand = await asUser(UID_A, async () => {
  const made = await db.query(
    `select public.create_invoice_from_unbilled('${matterA2Id}') as id`,
  );
  return (await db.query(`
    select vat_rate::text, subtotal::text, vat::text
    from public.invoices where id = '${made.rows[0].id}'
  `)).rows[0];
});
check("a new demand follows the firm's rate", secondDemand.vat_rate, "17.00");
check("and charges it", secondDemand.vat, (Number(secondDemand.subtotal) * 0.17).toFixed(2));
check("the demand already issued keeps its own", await asUser(UID_A, async () =>
  (await db.query(`select vat_rate::text from public.invoices where id = '${invoiceId}'`)).rows[0].vat_rate,
), "18.00");
await asUser(UID_A, async () => {
  await db.query(`update public.organizations set vat_rate = 18 where id = '${orgA}'`);
});

// Tied to the lines rather than to arithmetic written here: a total that
// disagrees with what it is made of is the bug worth catching, and hard-coded
// figures only test whether the test author can multiply.
const totals = await asUser(UID_A, async () =>
  (await db.query(`
    select
      (select sum(amount) from public.invoice_lines where invoice_id = '${invoiceId}')::text as lines_sum,
      subtotal::text, vat::text, total::text,
      round(subtotal * vat_rate / 100, 2)::text as expected_vat,
      (subtotal + vat)::text                    as expected_total
    from public.invoices where id = '${invoiceId}'
  `)).rows[0],
);
check("the subtotal is exactly what the lines add up to", totals.subtotal, totals.lines_sum);
check("VAT is the stored rate applied to it", totals.vat, totals.expected_vat);
check("and the total is subtotal plus VAT", totals.total, totals.expected_total);
// Two hours at 600 is the priced work on this matter.
check("which comes to two hours at the recorded rate", totals.subtotal, "1200.00");

// Every line came from an entry, and every one of those entries is now spoken
// for. Comparing the two counts is what proves nothing was billed loose.
const claimed = await asUser(UID_A, async () =>
  (await db.query(`
    select
      (select count(*) from public.time_entries where invoice_id = '${invoiceId}')::int as entries,
      (select count(*) from public.invoice_lines where invoice_id = '${invoiceId}')::int as lines
  `)).rows[0],
);
check("every line has an entry claimed behind it", claimed.entries, claimed.lines);
check("and that is the priced work on the matter", claimed.entries, 1);

// Billing the same work twice is the failure that costs a firm a client.
let billedTwice = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`select public.create_invoice_from_unbilled('${matterA2Id}')`);
  });
} catch (e) {
  billedTwice = /NOTHING_TO_BILL/.test(String(e.message));
}
check("the same work cannot be billed twice", billedTwice, true);

// Cancelling has to release the time, or the work is lost rather than rebilled.
await asUser(UID_A, async () => {
  await db.query(`select public.cancel_invoice('${invoiceId}')`);
});
const released = await asUser(UID_A, async () =>
  (await db.query(`
    select count(*)::int as n from public.time_entries where invoice_id = '${invoiceId}'
  `)).rows[0].n,
);
check("cancelling frees the time it had claimed", released, 0);
check("and the demand says it was cancelled", await asUser(UID_A, async () =>
  (await db.query(`select status::text from public.invoices where id = '${invoiceId}'`)).rows[0].status,
), "cancelled");

// Time recorded without a rate is real work nobody can price, and guessing on
// an invoice is the wrong kind of help.
await asUser(UID_A, async () => {
  await db.query(`
    insert into public.time_entries (org_id, matter_id, user_id, started_at, minutes, description)
    values ('${orgA}', '${matterA1.id}', '${UID_A}', now(), 45, 'ללא תעריף')
  `);
});
let unpriced = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`select public.create_invoice_from_unbilled('${matterA1.id}')`);
  });
} catch (e) {
  unpriced = /NOTHING_TO_BILL/.test(String(e.message));
}
check("unpriced work is not invented into a price", unpriced, true);

const internSeesInvoices = await asUser(UID_C_TIMER, async () =>
  (await db.query(`select id from public.invoices`)).rows.length,
);
check("an intern does not see the firm's invoices", internSeesInvoices, 0);

const bSeesInvoices = await asUser(UID_B, async () =>
  (await db.query(`select id from public.invoices`)).rows.length,
);
check("invoices are firm-scoped", bSeesInvoices, 0);

// --- soft delete actually hides things ---------------------------------------
// Regression: the write policies were declared FOR ALL, which covers SELECT.
// Permissive policies OR together, so for anyone able to write, the read
// policy's `deleted_at is null` never applied and a deleted client stayed
// visible. Every earlier check passed because none of them deleted a row and
// then looked for it.
const throwaway = await asUser(UID_A, async () => {
  const r = await db.query(`
    insert into public.clients (org_id, name, created_by)
    values ('${orgA}', 'לקוח למחיקה', '${UID_A}') returning id
  `);
  return r.rows[0].id;
});

const visibleBefore = await asUser(UID_A, async () =>
  (await db.query(`select id from public.clients where id = '${throwaway}'`)).rows.length,
);
check("a new client is visible", visibleBefore, 1);

// Second half of the same bug: once the read policy really applied, a plain
// UPDATE could no longer set deleted_at, because Postgres checks that policy
// against the new row. Deletion is a named function for exactly that reason.
let plainUpdateRefused = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`update public.clients set deleted_at = now() where id = '${throwaway}'`);
  });
} catch {
  plainUpdateRefused = true;
}
check("a plain update cannot delete a client", plainUpdateRefused, true);

await asUser(UID_A, async () => {
  await db.query(`select public.soft_delete_client('${throwaway}')`);
});

const visibleAfter = await asUser(UID_A, async () =>
  (await db.query(`select id from public.clients where id = '${throwaway}'`)).rows.length,
);
check("a deleted client is hidden, even from the owner", visibleAfter, 0);

const restored = await asUser(UID_A, async () => {
  await db.query(`select public.restore_client('${throwaway}')`);
  return (await db.query(`select id from public.clients where id = '${throwaway}'`)).rows.length;
});
check("and can be restored", restored, 1);

// Losing the client behind an open matter would orphan it on screen.
let blockedByMatter = false;
try {
  await asUser(UID_A, async () => {
    await db.query(`select public.soft_delete_client('${clientA}')`);
  });
} catch (e) {
  blockedByMatter = /HAS_OPEN_MATTERS/.test(String(e.message));
}
check("a client with an open matter cannot be deleted", blockedByMatter, true);

await asUser(UID_A, async () => {
  await db.query(`select public.soft_delete_client('${throwaway}')`);
});

// --- an intern reads but does not write -------------------------------------
const UID_C = "33333333-3333-3333-3333-333333333333";
await db.exec(`
  insert into auth.users (id, email) values ('${UID_C}', 'intern@example.com');
  insert into public.org_members (org_id, user_id, role, status, joined_at)
  values ('${orgA}', '${UID_C}', 'intern', 'active', now());
`);

const internSees = await asUser(UID_C, async () =>
  (await db.query(`select id from public.matters`)).rows.length,
);
check("an intern reads the firm's matters", internSees, 2);

const internWrote = await asUser(UID_C, async () => {
  const r = await db.query(`
    update public.matters set name = 'שונה בידי מתמחה' where id = '${matterA1.id}' returning id
  `);
  return r.rows.length;
});
check("an intern cannot change a matter", internWrote, 0);

const internOpenedClient = await asUser(UID_C, async () => {
  try {
    const r = await db.query(`
      insert into public.clients (org_id, name, created_by)
      values ('${orgA}', 'לקוח של מתמחה', '${UID_C}') returning id
    `);
    return r.rows.length;
  } catch {
    return 0;
  }
});
check("an intern cannot open a client", internOpenedClient, 0);

// --- privileges are exactly the intended list -------------------------------
// Regression: the real project granted anon 12 privileges the migration had not
// asked for, because 0001 relied on a dashboard setting instead of revoking.
const anonGrants = await db.query(`
  select count(*)::int as n
  from information_schema.role_table_grants
  where grantee = 'anon' and table_schema = 'public'
`);
check("anon holds no table privilege at all", anonGrants.rows[0].n, 0);

const authGrants = await db.query(`
  select table_name, string_agg(privilege_type, ',' order by privilege_type) as privs
  from information_schema.role_table_grants
  where grantee = 'authenticated' and table_schema = 'public'
  group by table_name
  order by table_name
`);
check("authenticated holds exactly the granted privileges", authGrants.rows, [
  { table_name: "active_timers", privs: "DELETE,INSERT,SELECT" },
  // Only DELETE at table level. Everything else is column-scoped, which is
  // what keeps the key write-only.
  { table_name: "ai_connections", privs: "DELETE" },
  { table_name: "audit_log", privs: "SELECT" },
  // Editable and deletable by their author only, which the policies decide.
  // The grant has to allow both for the policy to have anything to narrow.
  { table_name: "client_contacts", privs: "DELETE,INSERT,SELECT,UPDATE" },
  { table_name: "client_intakes", privs: "INSERT,SELECT,UPDATE" },
  { table_name: "clients", privs: "INSERT,SELECT,UPDATE" },
  { table_name: "conflict_checks", privs: "INSERT,SELECT" },
  { table_name: "documents", privs: "INSERT,SELECT,UPDATE" },
  { table_name: "events", privs: "INSERT,SELECT,UPDATE" },
  { table_name: "fee_agreements", privs: "INSERT,SELECT,UPDATE" },
  { table_name: "filing_bundle_items", privs: "DELETE,INSERT,SELECT,UPDATE" },
  { table_name: "filing_bundles", privs: "INSERT,SELECT,UPDATE" },
  // Answers are readable and never writable through the table: only
  // submit_intake creates them, which is what stops the firm from filling in
  // what the client said.
  { table_name: "intake_answers", privs: "SELECT" },
  { table_name: "intake_forms", privs: "INSERT,SELECT,UPDATE" },
  { table_name: "intake_questions", privs: "DELETE,INSERT,SELECT,UPDATE" },
  { table_name: "invoice_lines", privs: "SELECT" },
  { table_name: "invoice_numbers", privs: "SELECT" },
  { table_name: "invoices", privs: "SELECT,UPDATE" },
  { table_name: "matter_activity", privs: "INSERT,SELECT" },
  { table_name: "matter_numbers", privs: "SELECT" },
  { table_name: "matter_parties", privs: "INSERT,SELECT,UPDATE" },
  { table_name: "matters", privs: "INSERT,SELECT,UPDATE" },
  { table_name: "org_invitations", privs: "INSERT,SELECT,UPDATE" },
  { table_name: "org_members", privs: "DELETE,INSERT,SELECT,UPDATE" },
  { table_name: "organizations", privs: "SELECT,UPDATE" },
  // A payment schedule is corrected as often as it is agreed; a wrong date
  // that cannot be removed is a wrong date the diary keeps announcing.
  { table_name: "payment_milestones", privs: "DELETE,INSERT,SELECT,UPDATE" },
  { table_name: "profiles", privs: "SELECT,UPDATE" },
  { table_name: "tasks", privs: "INSERT,SELECT,UPDATE" },
  { table_name: "time_entries", privs: "INSERT,SELECT,UPDATE" },
  // Only DELETE here, and that is the design. Select, insert and update on
  // this table are granted per column so the gateway token can be written and
  // never read, and column grants do not show up in this view at all.
  { table_name: "whatsapp_connections", privs: "DELETE" },
]);

// Which makes the column list the thing actually worth asserting: every column
// but the token is readable, and adding one to the table does not quietly add
// it here.
const gatewayColumns = await db.query(`
  select column_name
  from information_schema.role_column_grants
  where grantee = 'authenticated'
    and table_name = 'whatsapp_connections'
    and privilege_type = 'SELECT'
  order by column_name
`);
check(
  "the token is the one column authenticated cannot select",
  gatewayColumns.rows.map((r) => r.column_name),
  [
    "created_at", "created_by", "id", "instance_id", "last_error",
    "last_error_at", "last_ok_at", "org_id", "phone", "provider", "updated_at",
  ],
);

// ---------------------------------------------------------------- intake
//
// The one door that opens outward, so it gets tested from outside: as anon,
// with nothing but a token, exactly like a client with a link.
console.log("\nschema · the intake door\n");

const intakeForm = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.intake_forms (org_id, name, intro)
    values ('${orgA}', 'שאלון פתיחת תיק', 'כמה פרטים לפני הפגישה')
    returning id
  `)).rows[0].id,
);

await asUser(UID_A, async () => {
  await db.query(`
    insert into public.intake_questions (org_id, form_id, position, type, label, required)
    values ('${orgA}', '${intakeForm}', 1, 'text', 'שם מלא', true),
           ('${orgA}', '${intakeForm}', 2, 'file', 'צילום תעודת זהות', true)
  `);
});

const intakeToken = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id)
    values ('${orgA}', '${clientA}', '${intakeForm}')
    returning token
  `)).rows[0].token,
);
check("a token is long enough to be unguessable", intakeToken.length, 64);

// As anon: no session, no membership, nothing but the string from the link.
const intakePeek = await asAnon(async () =>
  (await db.query(`select * from public.open_intake('${intakeToken}')`)).rows[0],
);
check("the link opens for a stranger", intakePeek.valid, true);
check("and names the firm", intakePeek.org_name, "משרד דניאל");
check("and the client it is for", intakePeek.client_name, "יוסף חיים כהן");
// Its two, and the identity number every form asks.
check("and carries the questions", intakePeek.questions.length, 3);

// The whole of what an outsider learns. If a column is ever added to the
// return type, this fails and somebody has to think about it.
// Thought about when two were added: whether the link was sent to nobody, and
// the sender's name, which the power of attorney prints anyway. The client's
// identity number was considered and left out — a forwarded link would show it
// to whoever received it.
check("and nothing else at all", Object.keys(intakePeek).sort(), [
  "client_name",
  "form_name",
  "intro",
  "is_new_client",
  "is_return",
  "lawyer_name",
  "org_name",
  "questions",
  "reason",
  "valid",
]);

const opened = await asUser(UID_A, async () =>
  (await db.query(`select status::text, opened_at from public.client_intakes where token = '${intakeToken}'`)).rows[0],
);
check("opening it is recorded for the firm", opened.status, "opened");

// A stranger cannot reach the tables the function reads from.
const anonTables = await asAnon(async () => {
  const blocked = [];
  for (const t of ["clients", "client_intakes", "intake_answers", "intake_questions"]) {
    try {
      await db.query(`select * from public.${t} limit 1`);
    } catch {
      blocked.push(t);
    }
  }
  return blocked;
});
check("and can read none of the tables behind it", anonTables.length, 4);

// An id from another firm's form, posted with a valid token. The only place in
// the schema where an outsider supplies an identifier.
const foreignQuestion = await asUser(UID_B, async () => {
  const f = (await db.query(`
    insert into public.intake_forms (org_id, name) values ('${orgB}', 'של משרד אחר') returning id
  `)).rows[0].id;
  return (await db.query(`
    insert into public.intake_questions (org_id, form_id, position, type, label)
    values ('${orgB}', '${f}', 1, 'text', 'שאלה זרה') returning id
  `)).rows[0].id;
});

let smuggled = "";
try {
  await asAnon(async () => {
    await db.query(`
      select public.submit_intake('${intakeToken}',
        '[{"question_id": "${foreignQuestion}", "text": "x"}]'::jsonb)
    `);
  });
} catch (e) {
  smuggled = e.message;
}
check("a question from another firm is refused", smuggled.includes("UNKNOWN_QUESTION"), true);

// Two firms seeded from the same template hold two sets of rows. Editing is
// the point of seeding, so the thing worth proving is that an edit cannot
// cross: firm B must not be able to reword, reorder or delete firm A's
// question, nor even see it.
const foreignEdits = await asUser(UID_A, async () => {
  const seen = (await db.query(`
    select count(*)::int as n from public.intake_questions where id = '${foreignQuestion}'
  `)).rows[0].n;
  const reworded = (await db.query(`
    update public.intake_questions set label = 'נגעתי בשאלה של אחר'
    where id = '${foreignQuestion}' returning id
  `)).rowCount;
  const removed = (await db.query(`
    delete from public.intake_questions where id = '${foreignQuestion}' returning id
  `)).rowCount;
  return { seen, reworded, removed };
});
check("another firm's question is invisible", foreignEdits.seen, 0);
check("rewording it changes nothing", foreignEdits.reworded, 0);
check("nor can it be deleted", foreignEdits.removed, 0);

// And it is genuinely untouched, not merely reported as such.
const foreignIntact = await asUser(UID_B, async () =>
  (await db.query(`select label from public.intake_questions where id = '${foreignQuestion}'`))
    .rows[0].label,
);
check("the other firm still has its own wording", foreignIntact, "שאלה זרה");

// The form itself, not only its questions. Renaming is how a firm makes a
// seeded questionnaire its own, so it must stop at the firm's own boundary.
const foreignForm = await asUser(UID_B, async () =>
  (await db.query(`select form_id from public.intake_questions where id = '${foreignQuestion}'`))
    .rows[0].form_id,
);
const formEdits = await asUser(UID_A, async () => {
  const seen = (await db.query(`
    select count(*)::int as n from public.intake_forms where id = '${foreignForm}'
  `)).rows[0].n;
  const renamed = (await db.query(`
    update public.intake_forms set name = 'נגעתי בשאלון של אחר', intro = 'וגם בפתיח'
    where id = '${foreignForm}' returning id
  `)).rowCount;
  return { seen, renamed };
});
check("another firm's form is invisible", formEdits.seen, 0);
check("and cannot be renamed", formEdits.renamed, 0);
const formIntact = await asUser(UID_B, async () =>
  (await db.query(`select name from public.intake_forms where id = '${foreignForm}'`)).rows[0].name,
);
check("the other firm keeps its form's name", formIntact, "של משרד אחר");

// Seeding a template reuses the identity question the form was born with, and
// rewords it when the template says something different. If the triggers
// refused that update the whole seed would unwind, and a brand-new firm would
// open with no questionnaires at all -- so prove the update is allowed, and
// that the guarantees around it still hold afterwards.
const bornId = await asUser(UID_A, async () => {
  const f = (await db.query(`
    insert into public.intake_forms (org_id, name) values ('${orgA}', 'שאלון מתבנית') returning id
  `)).rows[0].id;
  return (await db.query(`
    select id from public.intake_questions
    where form_id = '${f}' and fills = 'national_id'
  `)).rows[0].id;
});
check("a new form is born with the identity question", Boolean(bornId), true);

const reworded = await asUser(UID_A, async () => {
  await db.query(`
    update public.intake_questions
    set label = 'תעודת זהות או דרכון', help = 'כפי שהתבנית מנסחת'
    where id = '${bornId}'
  `);
  return (await db.query(`
    select label, help, required, depends_on_question_id as parent, fills
    from public.intake_questions where id = '${bornId}'
  `)).rows[0];
});
check("a template may reword it", reworded.label, "תעודת זהות או דרכון");
check("and rewrite its help", reworded.help, "כפי שהתבנית מנסחת");
check("it stays required", reworded.required, true);
check("it stays unconditional", reworded.parent, null);
check("and it is still the identity question", reworded.fills, "national_id");

let stillGuarded = "";
try {
  await asUser(UID_A, async () => {
    await db.query(`update public.intake_questions set fills = null where id = '${bornId}'`);
  });
} catch (e) {
  stillGuarded = e.message;
}
check("rewording does not unlock it", stillGuarded.includes("ID_QUESTION_REQUIRED"), true);

const answersAfterSmuggle = await asUser(UID_A, async () =>
  (await db.query(`select count(*)::int as n from public.intake_answers`)).rows[0].n,
);
check("and nothing was written on the way", answersAfterSmuggle, 0);

// The ordinary path.
const questionId = intakePeek.questions[0].id;
await asAnon(async () => {
  await db.query(`
    select public.submit_intake('${intakeToken}',
      '[{"question_id": "${questionId}", "text": "יוסף חיים כהן"}]'::jsonb)
  `);
});

const submitted = await asUser(UID_A, async () =>
  (await db.query(`
    select i.status::text, a.value_text
    from public.client_intakes i
    join public.intake_answers a on a.intake_id = i.id
    where i.token = '${intakeToken}'
  `)).rows[0],
);
check("the answer reaches the firm", submitted.value_text, "יוסף חיים כהן");
check("and the form is closed", submitted.status, "submitted");

// Single use. A link forwarded on, or opened twice, cannot overwrite what was
// already said -- and the firm's record of what the client answered is fixed.
let twice = "";
try {
  await asAnon(async () => {
    await db.query(`select public.submit_intake('${intakeToken}', '[]'::jsonb)`);
  });
} catch (e) {
  twice = e.message;
}
check("it cannot be submitted a second time", twice.includes("ALREADY_SUBMITTED"), true);

const spent = await asAnon(async () =>
  (await db.query(`select valid, reason from public.open_intake('${intakeToken}')`)).rows[0],
);
check("and a spent link says so rather than opening", spent.valid, false);
check("with a reason the screen can translate", spent.reason, "ALREADY_SUBMITTED");

// An expired one is refused by the same predicate the storage policy uses, so
// uploads stop at the same moment the form does.
const expiredIntake = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id, expires_at)
    values ('${orgA}', '${clientA}', '${intakeForm}', now() - interval '1 day')
    returning token
  `)).rows[0].token,
);
check("an expired link will not open", await asAnon(async () =>
  (await db.query(`select reason from public.open_intake('${expiredIntake}')`)).rows[0].reason,
), "EXPIRED");
check("and will not accept a file", await asUser(UID_A, async () =>
  (await db.query(`select public.intake_is_open('${expiredIntake}') as open`)).rows[0].open,
), false);
check("a made-up token is not open either", await asUser(UID_A, async () =>
  (await db.query(`select public.intake_is_open('nonsense') as open`)).rows[0].open,
), false);

// Documents can now hang off a client with no matter, which is how an intake
// arrives -- before anyone has opened a file.
const clientDoc = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.documents (org_id, client_id, storage_path, filename)
    values ('${orgA}', '${clientA}', '${orgA}/intake/x1', 'תעודת זהות.pdf')
    returning id, matter_id
  `)).rows[0],
);
check("a document can belong to a client with no matter", clientDoc.matter_id, null);

let nowhere = "";
try {
  await asUser(UID_A, async () => {
    await db.query(`
      insert into public.documents (org_id, storage_path, filename)
      values ('${orgA}', '${orgA}/intake/x2', 'יתום.pdf')
    `);
  });
} catch (e) {
  nowhere = e.message;
}
check("but one belonging to neither is refused", nowhere.includes("documents_belongs_somewhere"), true);


// A file the client attached becomes a document on their card, and only
// through the definer function: anonymous callers can write into a bucket and
// cannot write a row in documents, so this is the single path in.
const fileIntake = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id)
    values ('${orgA}', '${clientA}', '${intakeForm}') returning token
  `)).rows[0].token,
);
const fileQuestion = await asUser(UID_A, async () =>
  (await db.query(`
    select id from public.intake_questions where form_id = '${intakeForm}' and type = 'file'
  `)).rows[0].id,
);

await asAnon(async () => {
  await db.query(`
    select public.submit_intake('${fileIntake}',
      ('[{"question_id": "${fileQuestion}", "json": [{"path": "${fileIntake}/abc",
         "filename": "תעודת זהות.pdf", "mime": "application/pdf", "size": 1024}]}]')::jsonb)
  `);
});

const arrived = await asUser(UID_A, async () =>
  (await db.query(`
    select filename, bucket, client_id, matter_id
    from public.documents where intake_id = (
      select id from public.client_intakes where token = '${fileIntake}'
    )
  `)).rows[0],
);
check("an attached file lands on the client card", arrived.filename, "תעודת זהות.pdf");
check("in the bucket an outsider could write to", arrived.bucket, "intake-uploads");
check("belonging to the client", arrived.client_id, clientA);
check("and to no matter", arrived.matter_id, null);

// Who the card says produced the document.
//
// uploaded_by defaults to auth.uid(), and a firm testing its own form is
// signed in while filling it — so the default would put a lawyer's name on a
// document the client supplied. On a client card that is not a cosmetic slip:
// it is a record of who produced evidence, and nobody would think to doubt it.
const memberFilled = await asUser(UID_A, async () => {
  const token = (await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id)
    values ('${orgA}', '${clientA}', '${intakeForm}') returning token
  `)).rows[0].token;

  await db.query(`
    select public.submit_intake('${token}',
      ('[{"question_id": "${fileQuestion}", "json": [{"path": "${token}/xyz",
         "filename": "חוזה.pdf", "mime": "application/pdf", "size": 2048}]}]')::jsonb)
  `);

  return (await db.query(`
    select filename, uploaded_by, intake_id
    from public.documents where storage_path = '${token}/xyz'
  `)).rows[0];
});
check("a document sent through the link is recorded", memberFilled.filename, "חוזה.pdf");
check("credited to no member, even when a member was signed in", memberFilled.uploaded_by, null);
// What the screen reads to say the client sent it, instead of showing a blank.
check("and still traceable to the questionnaire", memberFilled.intake_id !== null, true);

// The browser refuses a wrong file type before uploading it, so the client on
// a phone is not made to push a video over cellular data to be told no at the
// end. That copy is only safe while it matches the bucket exactly: a type the
// browser admits and the bucket refuses is a client watching an upload finish
// and then fail, which is the failure this was written to remove.
const bucketTypes = (await db.query(
  `select allowed_mime_types from storage.buckets where id = 'intake-uploads'`,
)).rows[0].allowed_mime_types;
check(
  "the browser's list of file types is the bucket's list",
  [...ACCEPTED_TYPES].sort(),
  [...bucketTypes].sort(),
);

// A path outside the token's own folder is refused a second time here. The
// storage policy already refuses it on the way in; these answer different
// questions, and only one of them is about what ends up in the record.
const otherIntake = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id)
    values ('${orgA}', '${clientA}', '${intakeForm}') returning token
  `)).rows[0].token,
);
let stolen = "";
try {
  await asAnon(async () => {
    await db.query(`
      select public.submit_intake('${otherIntake}',
        ('[{"question_id": "${fileQuestion}", "json": [{"path": "${fileIntake}/abc",
           "filename": "של מישהו אחר.pdf"}]}]')::jsonb)
    `);
  });
} catch (e) {
  stolen = e.message;
}
check("a file from another intake's folder is refused", stolen.includes("FILE_OUTSIDE_INTAKE"), true);


// Deleting a document. The other soft deletes have existed since their tables
// did; this one was missing, so a file uploaded to the wrong client could not
// be taken off their card by anyone.
const docToRemove = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.documents (org_id, client_id, storage_path, filename)
    values ('${orgA}', '${clientA}', '${orgA}/client/x9', 'בטעות.pdf')
    returning id
  `)).rows[0].id,
);
await asUser(UID_A, async () => {
  await db.query(`select public.soft_delete_document('${docToRemove}')`);
});
check("a removed document leaves the card", await asUser(UID_A, async () =>
  (await db.query(`select count(*)::int as n from public.documents where id = '${docToRemove}'`)).rows[0].n,
), 0);

// Gone from the card is not gone from the database — a document withdrawn may
// still be something the firm has to produce.
//
// Read outside RLS on purpose. Asking as a member would count zero either way,
// because the read policy hides anything deleted, so the check would pass
// without proving the row survived. It has to be asked from where the policy
// does not apply.
const stillOnDisk = (await db.query(`
  select count(*)::int as n from public.documents
  where id = '${docToRemove}' and deleted_at is not null
`)).rows[0].n;
check("but the row survives, marked deleted", stillOnDisk, 1);

let removeTwice = "";
try {
  await asUser(UID_A, async () => {
    await db.query(`select public.soft_delete_document('${docToRemove}')`);
  });
} catch (e) {
  removeTwice = e.message;
}
check("removing it again says so plainly", removeTwice.includes("NOT_FOUND"), true);


// A form that comes back without everything.
//
// The client has the deed and has to ask the bank for the mortgage statement.
// The old model gave them two choices — abandon the form or upload nothing —
// and both end with the lawyer chasing them, which is the thing this feature
// exists to stop.
const partialToken = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id)
    values ('${orgA}', '${clientA}', '${intakeForm}') returning token
  `)).rows[0].token,
);
const textQ = await asUser(UID_A, async () =>
  (await db.query(`
    select id from public.intake_questions where form_id = '${intakeForm}' and type = 'text'
  `)).rows[0].id,
);
const fileQ = await asUser(UID_A, async () =>
  (await db.query(`
    select id from public.intake_questions where form_id = '${intakeForm}' and type = 'file'
  `)).rows[0].id,
);

await asAnon(async () => {
  await db.query(`
    select public.submit_intake('${partialToken}',
      ('[{"question_id": "${textQ}", "text": "יוסף חיים כהן"},
         {"question_id": "${fileQ}", "status": "later"}]')::jsonb)
  `);
});

const afterPartial = await asUser(UID_A, async () =>
  (await db.query(`
    select status::text, submitted_at from public.client_intakes where token = '${partialToken}'
  `)).rows[0],
);
check("a document still coming leaves the form open", afterPartial.status, "partial");
// The firm's "it arrived" banner must not fire on a half-finished return.
check("and it does not count as submitted", afterPartial.submitted_at, null);
check("the token still accepts an upload", await asUser(UID_A, async () =>
  (await db.query(`select public.intake_is_open('${partialToken}') as open`)).rows[0].open,
), true);

// The whole point of returning: only what is still owed.
const returning = await asAnon(async () =>
  (await db.query(`select is_return, questions from public.open_intake('${partialToken}')`)).rows[0],
);
check("coming back is marked as such", returning.is_return, true);
check("and only the outstanding document is asked for", returning.questions.length, 1);
check("which is the one left as still coming", returning.questions[0].id, fileQ);

// The document arrives.
await asAnon(async () => {
  await db.query(`
    select public.submit_intake('${partialToken}',
      ('[{"question_id": "${fileQ}", "status": "provided",
          "json": [{"path": "${partialToken}/deed", "filename": "נסח טאבו.pdf"}]}]')::jsonb)
  `);
});

const afterComplete = await asUser(UID_A, async () =>
  (await db.query(`
    select status::text, submitted_at is not null as done
    from public.client_intakes where token = '${partialToken}'
  `)).rows[0],
);
check("the last document closes the form", afterComplete.status, "submitted");
check("and it counts as submitted now", afterComplete.done, true);

// The answer given on the first visit survived the second.
check("the earlier answer was not lost", await asUser(UID_A, async () =>
  (await db.query(`
    select a.value_text from public.intake_answers a
    join public.client_intakes i on i.id = a.intake_id
    where i.token = '${partialToken}' and a.question_id = '${textQ}'
  `)).rows[0].value_text,
), "יוסף חיים כהן");

// "Does not apply to me" is an answer, not an omission: it must not hold the
// form open waiting for something that is never coming.
const naToken = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id)
    values ('${orgA}', '${clientA}', '${intakeForm}') returning token
  `)).rows[0].token,
);
await asAnon(async () => {
  await db.query(`
    select public.submit_intake('${naToken}',
      ('[{"question_id": "${textQ}", "text": "x"},
         {"question_id": "${fileQ}", "status": "not_applicable"}]')::jsonb)
  `);
});
check("not applicable closes the form rather than holding it", await asUser(UID_A, async () =>
  (await db.query(`select status::text from public.client_intakes where token = '${naToken}'`)).rows[0].status,
), "submitted");


// A firm cannot be left without an owner. The owner policy is FOR ALL, so
// before this an owner could demote themselves and lock the firm out of its
// own settings, invitations and billing, with nothing inside the product able
// to undo it.
let lastOwnerDemoted = "";
try {
  await asUser(UID_A, async () => {
    await db.query(`
      update public.org_members set role = 'lawyer'
      where org_id = '${orgA}' and user_id = '${UID_A}'
    `);
  });
} catch (e) {
  lastOwnerDemoted = e.message;
}
check("the only owner cannot demote themselves", lastOwnerDemoted.includes("LAST_OWNER"), true);

let lastOwnerRemoved = "";
try {
  await asUser(UID_A, async () => {
    await db.query(`
      delete from public.org_members where org_id = '${orgA}' and user_id = '${UID_A}'
    `);
  });
} catch (e) {
  lastOwnerRemoved = e.message;
}
check("nor remove themselves", lastOwnerRemoved.includes("LAST_OWNER"), true);

// Suspending is the third way out of a seat, and the quietest: the role still
// reads "owner" on the card while has_org_role, which counts only active
// members, stops answering yes. A firm locked that way looks fine in settings
// and works nowhere.
let lastOwnerSuspended = "";
try {
  await asUser(UID_A, async () => {
    await db.query(`
      update public.org_members set status = 'suspended'
      where org_id = '${orgA}' and user_id = '${UID_A}'
    `);
  });
} catch (e) {
  lastOwnerSuspended = e.message;
}
check("nor suspend themselves", lastOwnerSuspended.includes("LAST_OWNER"), true);

// With a second owner in place both become ordinary changes: the rule is
// about the firm keeping an owner, not about an owner being permanent.
await db.exec(`
  insert into public.org_members (org_id, user_id, role, status, joined_at)
  values ('${orgA}', '${UID_DIARY_INTERN}', 'owner', 'active', now())
  on conflict (org_id, user_id) do update set role = 'owner'
`);
let secondOwnerDemote = "ok";
try {
  await asUser(UID_A, async () => {
    await db.query(`
      update public.org_members set role = 'lawyer'
      where org_id = '${orgA}' and user_id = '${UID_A}'
    `);
  });
} catch (e) {
  secondOwnerDemote = e.message;
}
check("but with a second owner it is allowed", secondOwnerDemote, "ok");

// Put the firm back the way the rest of the suite expects it. Demoted rather
// than deleted: this colleague was a member before this check borrowed them,
// and removing the row instead cost a later test its subject.
await db.exec(`
  update public.org_members set role = 'owner'
  where org_id = '${orgA}' and user_id = '${UID_A}';
  update public.org_members set role = 'intern'
  where org_id = '${orgA}' and user_id = '${UID_DIARY_INTERN}';
`);


// The gateway token is full control of the firm's WhatsApp, so the whole
// design is that the application can write it and never read it back.
await asUser(UID_A, async () => {
  await db.query(`
    insert into public.whatsapp_connections (org_id, instance_id, api_token, phone)
    values ('${orgA}', '1101', 'secret-token', '972500000000')
  `);
});

let readToken = "";
try {
  await asUser(UID_A, async () => {
    await db.query(`select api_token from public.whatsapp_connections`);
  });
} catch (e) {
  readToken = e.message;
}
check("even an owner cannot read the token back", readToken.includes("permission denied"), true);

// select * has to fail too, or the protection is one careless query away.
let readAll = "";
try {
  await asUser(UID_A, async () => {
    await db.query(`select * from public.whatsapp_connections`);
  });
} catch (e) {
  readAll = e.message;
}
check("and select * is refused rather than quietly including it", readAll.includes("permission denied"), true);

check("but everything else about the connection reads", await asUser(UID_A, async () =>
  (await db.query(`select instance_id from public.whatsapp_connections`)).rows[0].instance_id,
), "1101");

// The audit trail is readable by every member of the firm, so a token written
// into it would walk straight past the column privileges.
const audited = (await db.query(`
  select after from public.audit_log where entity = 'whatsapp_connections' limit 1
`)).rows[0];
check("connecting is recorded", audited !== undefined, true);
check("without the token in the record", audited?.after?.api_token, undefined);
check("and with the rest of it", audited?.after?.instance_id, "1101");

// A colleague can see that the firm is connected, because they are the ones
// sending. Restricting this to owners meant the secretary's app concluded the
// firm had no connection and fell back to opening WhatsApp by hand — the exact
// work the connection removes, for the person doing most of it.
let colleagueSees = 0;
await asUser(UID_DIARY_INTERN, async () => {
  const r = await db.query(`select instance_id from public.whatsapp_connections`);
  colleagueSees = r.rows.length;
});
check("a colleague can see the firm is connected", colleagueSees, 1);

// And still cannot read the secret. The protection was never the row policy.
let colleagueToken = "";
try {
  await asUser(UID_DIARY_INTERN, async () => {
    await db.query(`select api_token from public.whatsapp_connections`);
  });
} catch (e) {
  colleagueToken = e.message;
}
check("but not the token", colleagueToken.includes("permission denied"), true);

// Another firm sees nothing at all, which is the line that matters.
let otherFirmSees = 0;
await asUser(UID_B, async () => {
  const r = await db.query(`select id from public.whatsapp_connections`);
  otherFirmSees = r.rows.length;
});
check("and another firm sees no connection at all", otherFirmSees, 0);


// ---------------------------------------------------------------- embeds
//
// PostgREST will not follow a foreign key into the auth schema, so a column
// that points there cannot be read alongside the person's name in one request:
// asking fails outright, and the screen listing people lists blanks. This has
// now caused the same bug twice, in matter_activity and in org_members, so the
// rule gets asserted rather than remembered.
//
// Two columns may still point at auth.users. profiles.id is the mirror itself
// and has nowhere else to point; audit_log.actor_id records who acted even
// after the profile is gone, which is the point of an audit trail.
console.log("\nschema · references into auth");
const authRefs = await db.query(`
  select c.relname as table_name, a.attname as column_name
  from pg_constraint k
  join pg_class c on c.oid = k.conrelid
  join pg_class ref on ref.oid = k.confrelid
  join pg_namespace n on n.oid = c.relnamespace
  join pg_namespace refn on refn.oid = ref.relnamespace
  join unnest(k.conkey) as col(num) on true
  join pg_attribute a on a.attrelid = c.oid and a.attnum = col.num
  where k.contype = 'f' and n.nspname = 'public' and refn.nspname = 'auth'
  order by c.relname, a.attname
`);
check("only the mirror and the audit trail reach into auth", authRefs.rows, [
  { table_name: "audit_log", column_name: "actor_id" },
  { table_name: "profiles", column_name: "id" },
]);

const seatWithName = await asUser(UID_A, async () =>
  (await db.query(`
    select p.email
    from public.org_members m
    join public.profiles p on p.id = m.user_id
    where m.user_id = '${UID_A}'
  `)).rows[0]?.email,
);
check("a seat can be read with the name attached", seatWithName, "daniel@example.com");

console.log("\nschema · what was said, and when the money is due\n");

// The call log. A client rings before there is a file and about things no file
// covers, so this hangs off the client rather than the matter.
const contact = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.client_contacts (org_id, client_id, channel, body)
    values ('${orgA}', '${clientA}', 'phone_in', 'התקשר, שאל מתי הכסף הראשון נכנס')
    returning id, actor_user_id, edited_at
  `)).rows[0],
);
check("a call is logged against the client", contact.actor_user_id, UID_A);
check("and is not marked edited on the way in", contact.edited_at, null);

const edited = await asUser(UID_A, async () =>
  (await db.query(`
    update public.client_contacts set body = 'התקשר, שאל מתי התשלום הראשון נכנס'
    where id = '${contact.id}' returning edited_at is not null as touched
  `)).rows[0].touched,
);
// Editable, because a call summary is typed while the client is still talking.
// Stamped, because a note that quietly changed is worth less than one that
// says it changed.
check("the author may fix what they wrote", edited, true);

let strangerEdited = 0;
await asUser(UID_C_TIMER, async () => {
  strangerEdited = (await db.query(`
    update public.client_contacts set body = 'לא אני כתבתי את זה'
    where id = '${contact.id}'
  `)).affectedRows ?? 0;
});
check("a colleague cannot rewrite somebody else's note", strangerEdited, 0);

let outsiderSaw = -1;
await asUser(UID_B, async () => {
  outsiderSaw = (await db.query(`select id from public.client_contacts`)).rows.length;
});
check("and another firm sees no calls at all", outsiderSaw, 0);

// --- the payment schedule ---------------------------------------------------
//
// Agreed once, in one contract, and needed on both sides' cards. It hangs off
// the matter and reaches a card either by owning the matter or by being a
// linked party on it.
const buyer = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.clients (org_id, kind, name, created_by)
    values ('${orgA}', 'individual', 'הקונה', '${UID_A}') returning id
  `)).rows[0].id,
);

await asUser(UID_A, async () => {
  await db.query(`
    insert into public.matter_parties (org_id, matter_id, side, name, client_id)
    values ('${orgA}', '${matterA2Id}', 'opposing', 'הקונה', '${buyer}')
  `);
});

const milestone = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.payment_milestones (org_id, matter_id, label, amount, due_date)
    values ('${orgA}', '${matterA2Id}', 'תשלום ראשון במעמד החתימה', 250000, current_date + 30)
    returning id, event_id
  `)).rows[0],
);
check("a payment date is entered on the matter", milestone.event_id !== null, true);

// The diary and the reminder mail already work on events. A payment date that
// needed its own copy of each would be three places to fix.
const mirrored = await asUser(UID_A, async () =>
  (await db.query(`
    select kind::text, all_day, remind_at < starts_at as reminds_first, deleted_at
    from public.events where id = '${milestone.event_id}'
  `)).rows[0],
);
check("it reaches the diary as a deadline", mirrored.kind, "deadline");
check("on a day rather than at a time", mirrored.all_day, true);
check("and is reminded about before it arrives", mirrored.reminds_first, true);

const sellerSees = await asUser(UID_A, async () =>
  (await db.query(`select label from public.client_payment_milestones('${clientA}')`)).rows,
);
check("the seller's card carries it", sellerSees.length, 1);

const buyerSees = await asUser(UID_A, async () =>
  (await db.query(`select label, matter_name from public.client_payment_milestones('${buyer}')`)).rows,
);
// The whole point of the linked party: the same agreed date, from the other
// side, without anybody re-typing it.
check("and so does the buyer's, through the link", buyerSees.length, 1);
check("naming the deal it came from", buyerSees[0]?.matter_name, "עסקת מכר דירה");

const unrelated = await asUser(UID_A, async () =>
  (await db.query(`select label from public.client_payment_milestones('${clientA}')`)).rows.length,
);
check("a client with no link to the deal is unaffected", unrelated, 1);

await asUser(UID_A, async () => {
  await db.query(`
    update public.payment_milestones set paid_at = current_date where id = '${milestone.id}'
  `);
});
// Asked outside the policy on purpose: the select policy on events filters
// `deleted_at is null`, so asking as a member cannot tell a cancelled entry
// from one that never existed — which is the very thing under test.
const afterPaid = (await db.query(`
  select deleted_at is not null as gone from public.events where id = '${milestone.event_id}'
`)).rows[0].gone;
// Nagging about money that already arrived is how a firm learns to ignore the
// diary.
check("paying it takes the date out of the diary", afterPaid, true);

await asUser(UID_A, async () => {
  await db.query(`
    update public.payment_milestones set paid_at = null where id = '${milestone.id}'
  `);
});
const afterUndo = (await db.query(`
  select deleted_at is null as back from public.events where id = '${milestone.event_id}'
`)).rows[0].back;
check("and marking it paid by mistake does not lose the date", afterUndo, true);

let otherFirmPayments = -1;
await asUser(UID_B, async () => {
  otherFirmPayments = (await db.query(`select id from public.payment_milestones`)).rows.length;
});
check("another firm sees no payment dates", otherFirmPayments, 0);

console.log("\nschema · searching inside the documents\n");

// Text pulled out of a file so it can be searched. A photograph has none,
// which is the whole reason the AI search exists beside this one.
await asUser(UID_A, async () => {
  await db.query(`
    insert into public.documents
      (org_id, client_id, storage_path, filename, mime, text_content, text_pages, text_state)
    values
      ('${orgA}', '${clientA}', 'x/1', 'נסח טאבו.pdf', 'application/pdf',
       'לשכת רישום המקרקעין. הנכס רשום על שם המוכר. אין שעבודים.',
       '["לשכת רישום המקרקעין.", "הנכס רשום על שם המוכר. אין שעבודים."]'::jsonb, 'done'),
      ('${orgA}', '${clientA}', 'x/2', 'הסכם מכר.pdf', 'application/pdf',
       'התמורה תשולם בשלושה תשלומים. התשלום הראשון במעמד החתימה.',
       '["מבוא והגדרות.", "התמורה תשולם בשלושה תשלומים.", "התשלום הראשון במעמד החתימה."]'::jsonb, 'done'),
      ('${orgA}', '${clientA}', 'x/3', 'תמונה.jpg', 'image/jpeg', null, null, 'no_text')
  `);
});

const docByName = await asUser(UID_A, async () =>
  (await db.query(`select filename, where_found from public.search_client_documents('${clientA}', 'טאבו')`)).rows,
);
check("a word in the file name finds the file", docByName[0]?.filename, "נסח טאבו.pdf");
check("and says that is where it matched", docByName[0]?.where_found, "filename");

const byContent = await asUser(UID_A, async () =>
  (await db.query(`select filename, where_found, snippet from public.search_client_documents('${clientA}', 'שעבודים')`)).rows,
);
check("a word inside the file finds it too", byContent[0]?.filename, "נסח טאבו.pdf");
check("named as a content match", byContent[0]?.where_found, "content");
// So the firm can see why a file came back without opening it.
check("with the surrounding words", byContent[0]?.snippet?.includes("שעבודים"), true);

// The reason this is a substring match and not to_tsvector: Postgres has no
// Hebrew dictionary, so "בשלושה" and "שלושה" would index as unrelated words
// and a lawyer searching the second would not find the first.
const prefixed = await asUser(UID_A, async () =>
  (await db.query(`select filename from public.search_client_documents('${clientA}', 'שלושה')`)).rows,
);
check("a word wearing a Hebrew prefix is still found", prefixed[0]?.filename, "הסכם מכר.pdf");

const nothing = await asUser(UID_A, async () =>
  (await db.query(`select filename from public.search_client_documents('${clientA}', 'משכנתא')`)).rows.length,
);
check("a word in none of them finds none of them", nothing, 0);

let docOutsiderFound = -1;
await asUser(UID_B, async () => {
  docOutsiderFound = (await db.query(`
    select filename from public.search_client_documents('${clientA}', 'טאבו')
  `)).rows.length;
});
// The function runs as the caller, so row level security answers this rather
// than a filter the function could have forgotten.
check("another firm searching the same client finds nothing", docOutsiderFound, 0);

// Which page, because "it is in the contract" is not an answer when the
// contract runs to forty pages.
const paged = await asUser(UID_A, async () =>
  (await db.query(`select filename, page, pages from public.search_client_documents('${clientA}', 'החתימה')`)).rows[0],
);
check("a hit names the page it is on", paged.page, 3);
check("and how many pages there are, so it reads as 3 of 3", paged.pages, 3);

const earlier = await asUser(UID_A, async () =>
  (await db.query(`select page from public.search_client_documents('${clientA}', 'שעבודים')`)).rows[0],
);
check("a hit on a different page says so", earlier.page, 2);

console.log("\nschema · searching a whole sentence\n");

// The case this was built for: a lawyer thinks in a question, not in a keyword,
// and guessing the wrong single word looks exactly like the document not
// existing.
const sentence = await asUser(UID_A, async () =>
  (await db.query(`
    select filename, page, matched, asked
    from public.search_client_documents('${clientA}', 'מתי משולם התשלום הראשון ובמקרקעין')
  `)).rows,
);
check("the document holding most of the sentence comes first", sentence[0]?.filename, "הסכם מכר.pdf");
// Page two, where both "תשלום" and "שולם" appear, over page three where only
// one does. The page offered is where most of the question is discussed.
check("on the page most of the sentence appears", sentence[0]?.page, 2);
// Four, not five: "מתי" is a question word that appears in no contract ever
// written, and counting it would make three matches out of four read as three
// out of five.
check("counting only the words worth searching for", sentence[0]?.asked, 4);
// Three of the four. "משולם" found "תשולם" through its stem, which is the
// whole point of stripping prefixes; only "מתי" is genuinely absent. Showing
// which words landed is what lets a searcher tell a strong hit from a weak one.
check("and which of them were found", [...sentence[0].matched].sort(), ["הראשון", "התשלום", "משולם"]);

// Ranking, not filtering. A document with one of the words is still worth
// offering after the one with two.
check("a weaker match still appears, below", sentence.length > 1, true);
check(
  "with fewer words matched",
  sentence[1].matched.length < sentence[0].matched.length,
  true,
);

console.log("\nschema · hebrew prefixes\n");

// Substring matching already goes one way: חוזה is inside בחוזה. This is the
// other way, which is the direction a person typing a sentence actually hits.
const prefixed2 = await asUser(UID_A, async () =>
  (await db.query(`select filename from public.search_client_documents('${clientA}', 'ובמקרקעין')`)).rows,
);
check("a word typed with prefixes finds the bare word", prefixed2[0]?.filename, "נסח טאבו.pdf");

check(
  "stripping stops before the word disappears",
  (await db.query(`select public.hebrew_stem('מכר') as s`)).rows[0].s,
  "מכר",
);
check(
  "and takes off at most two",
  (await db.query(`select public.hebrew_stem('וההסכמים') as s`)).rows[0].s,
  "הסכמים",
);

// The bound is four characters, not three. It was three until "משולם" came
// back as "ולם" — a fragment that sits inside עולם, אולם and שולם alike, and
// would have quietly turned a search for one word into a search for a
// syllable.
check(
  "and stops before the stem becomes a syllable",
  (await db.query(`select public.hebrew_stem('משולם') as s`)).rows[0].s,
  "שולם",
);

// ך ם ן ף ץ are the same letters as כ מ נ פ צ, written differently because
// they end a word — and different characters entirely to a substring search.
// Without folding them, "תשלום" does not find "תשלומים", which is every plural
// and every suffix in the language.
const folded = await asUser(UID_A, async () =>
  (await db.query(`
    select filename, page from public.search_client_documents('${clientA}', 'תשלום')
  `)).rows[0],
);
check("a word ending in a final letter finds its plural", folded?.filename, "הסכם מכר.pdf");
check("on the page the plural is on", folded?.page, 2);

// A query of nothing but common words would otherwise match every document
// and rank by nothing at all.
const stop = await asUser(UID_A, async () =>
  (await db.query(`select filename from public.search_client_documents('${clientA}', 'של את על')`)).rows.length,
);
check("a sentence of only common words finds nothing", stop, 0);

// Found on a real card: a search for "מתי נמסרת החזקה ומה גובה התמורה" offered
// a land registry extract, on the strength of "ומה" — "מה" wearing a vav,
// which matched because "רשומה" contains those three letters. A stop word with
// a prefix on it is still a stop word.
const prefixedStop = await asUser(UID_A, async () =>
  (await db.query(`select word from public.search_words('ומה שמה והמה')`)).rows.length,
);
check("a common word with a prefix is still ignored", prefixedStop, 0);

// Two letters inside a Hebrew document match somewhere every time.
const tiny = await asUser(UID_A, async () =>
  (await db.query(`select word from public.search_words('בי גן')`)).rows.length,
);
check("and a two letter stem is not a search term", tiny, 0);

// The words that carry meaning survive all of it.
const kept = await asUser(UID_A, async () =>
  (await db.query(`select word from public.search_words('מתי נמסרת החזקה ומה גובה התמורה') order by word`)).rows.map((r) => r.word),
);
check("while the real words are kept", kept, ["גובה", "החזקה", "התמורה", "נמסרת"]);

console.log("\nschema · the firm's own AI key\n");

await asUser(UID_A, async () => {
  await db.query(`
    insert into public.ai_connections (org_id, api_key, model)
    values ('${orgA}', 'sk-ant-secret-value', 'claude-sonnet-5')
  `);
});

let aiKeyRead = "";
await asUser(UID_A, async () => {
  try {
    await db.query(`select api_key from public.ai_connections`);
    aiKeyRead = "allowed";
  } catch (e) {
    aiKeyRead = e.code === "42501" ? "refused" : `other:${e.code}`;
  }
});
check("even an owner cannot read the key back", aiKeyRead, "refused");

let aiStarRead = "";
await asUser(UID_A, async () => {
  try {
    await db.query(`select * from public.ai_connections`);
    aiStarRead = "allowed";
  } catch (e) {
    aiStarRead = e.code === "42501" ? "refused" : `other:${e.code}`;
  }
});
// A query that wants the key has to name it, and naming it is refused. This is
// what turns "we sent the key to the browser" into an error rather than a
// code review.
check("and select * is refused rather than quietly including it", aiStarRead, "refused");

const aiVisible = await asUser(UID_A, async () =>
  (await db.query(`select provider, model from public.ai_connections`)).rows[0],
);
check("everything else about the connection reads", aiVisible.model, "claude-sonnet-5");

// The trap this nearly walked into: write_audit_redacted was written for
// whatsapp_connections and strips 'api_token'. This table's secret is called
// 'api_key', so the untouched function would have written it into audit_log —
// which every member can read — carrying it straight past the column grants.
const aiAudited = (await db.query(`
  select after::text as after from public.audit_log
  where entity = 'ai_connections' order by created_at desc limit 1
`)).rows[0].after;
check("connecting is recorded", aiAudited.includes("claude-sonnet-5"), true);
check("without the key in the record", aiAudited.includes("sk-ant-secret-value"), false);

let aiColleagueKey = "";
await asUser(UID_C_TIMER, async () => {
  try {
    await db.query(`select api_key from public.ai_connections`);
    aiColleagueKey = "allowed";
  } catch (e) {
    aiColleagueKey = "refused";
  }
});
check("nor can a colleague", aiColleagueKey, "refused");

const aiColleagueSees = await asUser(UID_C_TIMER, async () =>
  (await db.query(`select model from public.ai_connections`)).rows.length,
);
// Every member uses the button, so every member may know it is on.
check("but a colleague can see the search is available", aiColleagueSees, 1);

let otherFirmAi = -1;
await asUser(UID_B, async () => {
  otherFirmAi = (await db.query(`select model from public.ai_connections`)).rows.length;
});
check("and another firm sees no connection at all", otherFirmAi, 0);

console.log("\nschema · deleting a file stops it asking\n");

const doomed = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.matters (org_id, client_id, name, created_by)
    values ('${orgA}', '${clientA}', 'תיק שייסגר', '${UID_A}') returning id
  `)).rows[0].id,
);
const doomedEvent = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.events (org_id, matter_id, title, starts_at, remind_at)
    values ('${orgA}', '${doomed}', 'דיון הוכחות', now() + interval '30 days', now() + interval '27 days')
    returning id
  `)).rows[0].id,
);
const doomedTask = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.tasks (org_id, matter_id, title, created_by)
    values ('${orgA}', '${doomed}', 'להכין תצהיר', '${UID_A}') returning id
  `)).rows[0].id,
);
await asUser(UID_A, async () => {
  await db.query(`
    insert into public.payment_milestones (org_id, matter_id, label, amount, due_date)
    values ('${orgA}', '${doomed}', 'תשלום', 1000, current_date + 20)
  `);
});

await asUser(UID_A, async () => {
  await db.query(`select public.soft_delete_matter('${doomed}')`);
});

// Asked outside the policy, which hides deleted rows and so cannot tell a
// cancelled entry from one that never existed.
const leftInDiary = (await db.query(`
  select count(*)::int as n from public.events
  where matter_id = '${doomed}' and deleted_at is null
`)).rows[0].n;
// Each of these would have kept its place in the diary and kept sending a
// reminder about a file that no longer exists — and with the matter gone,
// nothing left on the entry to say what the reminder was for.
check("a deleted file takes its diary entries with it", leftInDiary, 0);

const taskState = (await db.query(`
  select status::text as s from public.tasks where id = '${doomedTask}'
`)).rows[0].s;
// Cancelled, not done. Nobody did it, and the enum has three values for a
// reason.
check("and its open tasks are cancelled rather than completed", taskState, "cancelled");

const markedNotGone = (await db.query(`
  select deleted_at is not null as gone from public.events where id = '${doomedEvent}'
`)).rows[0].gone;
check("the entry is marked, not destroyed", markedNotGone, true);

console.log("\nschema · a question that depends on another\n");

// A question the client only sees if they answered the one before it a certain
// way. Nothing tested this before, and it is the feature a firm notices fastest
// when it is wrong: a tenancy agreement asked of somebody who owns the flat.
const condForm = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.intake_forms (org_id, name, created_by)
    values ('${orgA}', 'שאלון מותנה', '${UID_A}') returning id
  `)).rows[0].id,
);
const parentQ = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.intake_questions (org_id, form_id, position, type, label, options, required)
    values ('${orgA}', '${condForm}', 1, 'single_choice', 'האם הדירה מושכרת?',
            '["מושכרת","גרים בה"]'::jsonb, true)
    returning id
  `)).rows[0].id,
);
await asUser(UID_A, async () => {
  await db.query(`
    insert into public.intake_questions
      (org_id, form_id, position, type, label, required, depends_on_question_id, depends_on_value)
    values ('${orgA}', '${condForm}', 2, 'file', 'נא לצרף חוזה שכירות', true,
            '${parentQ}', 'מושכרת')
  `);
});

const condIntake = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id)
    values ('${orgA}', '${clientA}', '${condForm}') returning token
  `)).rows[0].token,
);

const condOpened = await asAnon(async () =>
  (await db.query(`select questions from public.open_intake('${condIntake}')`)).rows[0].questions,
);
const dependent = condOpened.find((q) => q.label === 'נא לצרף חוזה שכירות');

check("the link hands the client both questions, after the identity number", condOpened.length, 3);
// The whole condition has to survive the trip. The browser decides what to
// show, and it can only decide with these two fields in hand — without them
// every client is asked for a tenancy agreement.
check("and the dependent one carries which question it hangs on", dependent.depends_on_question_id, parentQ);
check("and which answer turns it on", dependent.depends_on_value, "מושכרת");
// The parent must come first, or the client is asked the dependent question
// before the answer that decides it exists.
check(
  "with the question it depends on ahead of it",
  condOpened.findIndex((q) => q.id === parentQ) < condOpened.indexOf(dependent),
  true,
);

// A condition points at the text of the answer, so renaming that answer breaks
// it — the question it guards is never shown to anybody again, and nothing
// says so.
await asUser(UID_A, async () => {
  await db.query(`
    update public.intake_questions
    set options = '["מושכרת לדייר","גרים בה"]'::jsonb
    where id = '${parentQ}'
  `);
});
const followed = (await db.query(`
  select depends_on_value as v from public.intake_questions
  where form_id = '${condForm}' and depends_on_question_id = '${parentQ}'
`)).rows[0].v;
check("renaming an answer carries its conditions along", followed, "מושכרת לדייר");

// Two edits at once could be two renames or one reorder, and those want
// opposite answers. A wrong guess points the condition at the wrong answer,
// which is worse than one that visibly points at nothing.
await asUser(UID_A, async () => {
  await db.query(`
    update public.intake_questions
    set options = '["גרים בה","מושכרת לדייר"]'::jsonb
    where id = '${parentQ}'
  `);
});
const notGuessed = (await db.query(`
  select depends_on_value as v from public.intake_questions
  where form_id = '${condForm}' and depends_on_question_id = '${parentQ}'
`)).rows[0].v;
check("but a reorder is not guessed at", notGuessed, "מושכרת לדייר");

// Adding an answer changes the length, which is not a rename either.
await asUser(UID_A, async () => {
  await db.query(`
    update public.intake_questions
    set options = '["גרים בה","מושכרת לדייר","בהליכי פינוי"]'::jsonb
    where id = '${parentQ}'
  `);
});
const afterAdd = (await db.query(`
  select depends_on_value as v from public.intake_questions
  where form_id = '${condForm}' and depends_on_question_id = '${parentQ}'
`)).rows[0].v;
check("and adding one leaves the condition where it was", afterAdd, "מושכרת לדייר");

// Nothing may separate a dependent question from the one it hangs off. Not the
// arrows, not an edit, not a direct write — the order is kept by the database,
// so a screen that draws it nested is drawing something true.
await asUser(UID_A, async () => {
  await db.query(`
    insert into public.intake_questions (org_id, form_id, position, type, label)
    values ('${orgA}', '${condForm}', 3, 'text', 'שאלה שאחריה'),
           ('${orgA}', '${condForm}', 4, 'text', 'ועוד אחת')
  `);
});

// Pushed to the bottom of the form, as far from its parent as it can go.
await asUser(UID_A, async () => {
  await db.query(`
    update public.intake_questions set position = 9
    where form_id = '${condForm}' and depends_on_question_id = '${parentQ}'
  `);
});

const held = await asUser(UID_A, async () =>
  (await db.query(`
    select label from public.intake_questions
    where form_id = '${condForm}' order by position
  `)).rows.map((r) => r.label),
);
// Straight back under its parent. The client is asked in this order and has no
// indentation to read, so a question sitting six rows below the answer that
// decides it is a question asked of the wrong people.
check("a dependent question cannot be moved away from its parent", held, [
  "מספר תעודת זהות",
  "האם הדירה מושכרת?",
  "נא לצרף חוזה שכירות",
  "שאלה שאחריה",
  "ועוד אחת",
]);

const settled = await asUser(UID_A, async () =>
  (await db.query(`select public.questions_are_tidy('${condForm}') as t`)).rows[0].t,
);
check("and the form reports itself in order", settled, true);

// Removing the parent would set depends_on_question_id to null and quietly
// promote the question: one written for tenants becomes one every client is
// asked. Deleting it instead would throw away work. So the firm is asked to
// decide.
let refused = "";
await asUser(UID_A, async () => {
  try {
    await db.query(`delete from public.intake_questions where id = '${parentQ}'`);
    refused = "allowed";
  } catch (e) {
    refused = e.message.includes("HAS_DEPENDENT_QUESTIONS") ? "refused" : e.message;
  }
});
check("a question others hang off cannot simply be removed", refused, "refused");

// The dependent one goes freely; nothing hangs off it.
let childGone = "";
await asUser(UID_A, async () => {
  await db.query(`
    delete from public.intake_questions
    where form_id = '${condForm}' and depends_on_question_id = '${parentQ}'
  `);
  childGone = "ok";
});
check("and once it is gone the parent can be too", childGone, "ok");

// Writing a new order used to go out as an upsert of {id, position} pairs. An
// upsert is an insert, so row level security judged it against a proposed row
// with no org_id — belonging to no firm, and refused. The firm was told it had
// no permission to do a thing it was entitled to do.
const orderForm = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.intake_forms (org_id, name, created_by)
    values ('${orgA}', 'סדר', '${UID_A}') returning id
  `)).rows[0].id,
);
const oq = [];
for (const [n, label] of [[1, "ראשונה"], [2, "שנייה"], [3, "שלישית"]]) {
  oq.push(
    await asUser(UID_A, async () =>
      (await db.query(`
        insert into public.intake_questions (org_id, form_id, position, type, label)
        values ('${orgA}', '${orderForm}', ${n}, 'text', '${label}') returning id
      `)).rows[0].id,
    ),
  );
}

// Every form starts with its identity-number question, which an order has to
// place like any other.
const orderId = (
  await db.query(`select id from public.intake_questions where form_id = '${orderForm}' and fills = 'national_id'`)
).rows[0].id;

await asUser(UID_A, async () => {
  await db.query(`
    select public.set_question_order('${orderForm}',
      array['${orderId}','${oq[2]}','${oq[0]}','${oq[1]}']::uuid[])
  `);
});
const reordered = await asUser(UID_A, async () =>
  (await db.query(`
    select label from public.intake_questions
    where form_id = '${orderForm}' order by position
  `)).rows.map((r) => r.label),
);
check("a firm can write a new order", reordered, ["מספר תעודת זהות", "שלישית", "ראשונה", "שנייה"]);

// An intern reads the questionnaire and does not arrange it.
let internOrder = "";
await asUser(UID_DIARY_INTERN, async () => {
  try {
    await db.query(`
      select public.set_question_order('${orderForm}', array['${orderId}','${oq[0]}','${oq[1]}','${oq[2]}']::uuid[])
    `);
    internOrder = "allowed";
  } catch (e) {
    internOrder = e.message.includes("FORBIDDEN") ? "refused" : e.message;
  }
});
check("an intern cannot rearrange it", internOrder, "refused");

// Naming a question from elsewhere is how one firm would renumber another's.
let foreign = "";
await asUser(UID_A, async () => {
  try {
    await db.query(`
      select public.set_question_order('${orderForm}',
        array['${orderId}','${oq[0]}','${oq[1]}','${parentQ}']::uuid[])
    `);
    foreign = "allowed";
  } catch (e) {
    foreign = e.message.includes("NOT_FOUND") ? "refused" : e.message;
  }
});
check("and a question from another form is refused", foreign, "refused");

// A partial list would leave the rest holding positions that collide.
let partial = "";
await asUser(UID_A, async () => {
  try {
    await db.query(`select public.set_question_order('${orderForm}', array['${oq[0]}']::uuid[])`);
    partial = "allowed";
  } catch (e) {
    partial = e.message.includes("INCOMPLETE_ORDER") ? "refused" : e.message;
  }
});
check("as is an order that leaves questions out", partial, "refused");

console.log("\nschema · a questionnaire sent before there is a client\n");

// A form that cannot say who answered it cannot be sent to nobody: the answers
// would come back with no card to land on and no way to find one.
let leadUnnamed = "";
await asUser(UID_A, async () => {
  try {
    await db.query(`insert into public.client_intakes (org_id, form_id) values ('${orgA}', '${intakeForm}')`);
    leadUnnamed = "allowed";
  } catch (e) {
    leadUnnamed = e.message.includes("FORM_CANNOT_OPEN_CLIENT") ? "refused" : e.message;
  }
});
check("a form that does not ask who you are cannot go out to nobody", leadUnnamed, "refused");

const leadForm = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.intake_forms (org_id, name, created_by)
    values ('${orgA}', 'פנייה חדשה', '${UID_A}') returning id
  `)).rows[0].id,
);
const leadQ = {};
for (const [key, pos, type, label, fills] of [
  ["name", 1, "text", "שם מלא", "name"],
  ["phone", 2, "text", "טלפון נייד", "phone"],
  ["doc", 3, "file", "צילום תעודת זהות", null],
]) {
  leadQ[key] = await asUser(UID_A, async () =>
    (await db.query(`
      insert into public.intake_questions (org_id, form_id, position, type, label, fills, required)
      values ('${orgA}', '${leadForm}', ${pos}, '${type}', '${label}',
              ${fills ? `'${fills}'` : "null"}, false)
      returning id
    `)).rows[0].id,
  );
}

// Not written by the test: every form is born with it.
leadQ.id = (
  await db.query(`select id from public.intake_questions where form_id = '${leadForm}' and fills = 'national_id'`)
).rows[0].id;

const newLead = async () =>
  asUser(UID_A, async () =>
    (await db.query(`
      insert into public.client_intakes (org_id, form_id) values ('${orgA}', '${leadForm}')
      returning token
    `)).rows[0].token,
  );

const leadAnswer = (token, { name, phone, id }) =>
  asAnon(async () => {
    const items = [
      name !== undefined && { question_id: leadQ.name, text: name },
      phone !== undefined && { question_id: leadQ.phone, text: phone },
      id !== undefined && { question_id: leadQ.id, text: id },
      {
        question_id: leadQ.doc,
        json: [{ path: `${token}/tz`, filename: "tz.jpg", mime: "image/jpeg", size: 10 }],
      },
    ].filter(Boolean);
    await db.query(`select public.submit_intake('${token}', $1::jsonb)`, [JSON.stringify(items)]);
  });

const leadAfter = (token) =>
  db
    .query(`
      select i.client_id, i.client_resolution, c.name, c.phone, c.national_id,
             k.hit_count, k.performed_by, k.results
      from public.client_intakes i
      left join public.clients c on c.id = i.client_id
      left join public.conflict_checks k on k.id = i.conflict_check_id
      where i.token = '${token}'
    `)
    .then((r) => r.rows[0]);

const lead1 = await newLead();

const leadView = await asAnon(async () =>
  (await db.query(`select * from public.open_intake('${lead1}')`)).rows[0],
);
check("the link knows it was sent to nobody", leadView.is_new_client, true);
// Marked optional in the builder, but they are how the client is found. A
// client who skips them sends answers nobody can put anywhere.
const leadRequired = Object.fromEntries(leadView.questions.map((q) => [q.fills ?? q.label, q.required]));
check("so the name is required whatever the builder says", leadRequired.name, true);
check("and so is the phone", leadRequired.phone, true);
// The identity number too: it is what tells one person from another.
check("and so is the identity number", leadRequired.national_id, true);

await leadAnswer(lead1, { name: "דנה ישראלי", phone: "052-777 8888", id: "345678908" });
const leadOpened = await leadAfter(lead1);
check("a client nobody had heard of is opened from the answers", leadOpened.client_resolution, "created");
check("under the name they gave", leadOpened.name, "דנה ישראלי");
check("with the phone to call them on", leadOpened.phone, "052-777 8888");
check("and their identity number", leadOpened.national_id, "345678908");

const leadDoc = (
  await db.query(`select client_id from public.documents where storage_path = '${lead1}/tz'`)
).rows[0];
// The files are written after the client is settled, so they land on a card
// rather than on nothing.
check("and what they sent lands on that card", leadDoc.client_id, leadOpened.client_id);

// The conflict check a client opened by hand gets, kept whatever it found.
check("a conflict check was run before the card was opened", leadOpened.hit_count, 0);
check("recorded as nobody's — the client ran it by answering", leadOpened.performed_by, null);

// The same person again, from a different phone. The identity number is the
// person, so this is the same card — and the phone already on it stays.
const lead2 = await newLead();
await leadAnswer(lead2, { name: "דנה ישראלי", phone: "054-000 1111", id: "345678908" });
const leadAgain = await leadAfter(lead2);
check("the same identity number finds the same client", leadAgain.client_id, leadOpened.client_id);
check("and says that is how", leadAgain.client_resolution, "national_id");
check("without overwriting what the card already said", leadAgain.phone, "052-777 8888");

// No Israeli identity number — a passport — but the same phone and the same
// name, typed differently.
const lead3 = await newLead();
await leadAnswer(lead3, { name: "  דנה  ישראלי ", phone: "+972527778888", id: "דרכון 77881234" });
const leadByPhone = await leadAfter(lead3);
check("the same phone and name find the same client", leadByPhone.client_id, leadOpened.client_id);
check("and say that is how", leadByPhone.client_resolution, "phone");

// The same phone and a different name: a husband, a daughter, a flatmate. A
// firm that files a husband's documents on his wife's card has a
// confidentiality problem, not a duplicate.
const lead4 = await newLead();
await leadAnswer(lead4, { name: "משה ישראלי", phone: "0527778888", id: "123456782" });
const leadHousehold = await leadAfter(lead4);
check("a shared phone alone does not merge two people", leadHousehold.client_resolution, "created");
check("so they get their own card", leadHousehold.client_id !== leadOpened.client_id, true);

// Somebody the firm acts against.
await asUser(UID_A, async () => {
  await db.query(`
    insert into public.matter_parties (org_id, matter_id, side, name, national_id)
    values ('${orgA}', '${matterA2Id}', 'opposing', 'אבנר גולן', '222333445')
  `);
});
const lead5 = await newLead();
await leadAnswer(lead5, { name: "אבנר גולן", phone: "0501234567", id: "222-333-445" });
const leadConflicted = await leadAfter(lead5);
check("somebody the firm acts against is flagged by the check", leadConflicted.hit_count >= 1, true);
check(
  "as the other side of a matter",
  leadConflicted.results.some((h) => h.source === "party_opposing" && h.matched_on === "national_id"),
  true,
);

// A father and a son: one name, one phone, two identity numbers. Matching on
// the phone and name alone would put the son's documents on his father's card.
const lead7 = await newLead();
await leadAnswer(lead7, { name: "דנה ישראלי", phone: "0527778888", id: "039485719" });
const leadNamesake = await leadAfter(lead7);
check("the same name and phone with a different identity number is somebody else", leadNamesake.client_resolution, "created");
check("so they are not put on the other's card", leadNamesake.client_id !== leadOpened.client_id, true);

// Typed without the leading zero, the way people write it.
const lead8 = await newLead();
await leadAnswer(lead8, { name: "דנה ישראלי", phone: "0500000000", id: "39485719" });
check("an identity number without its leading zero finds the same client", (await leadAfter(lead8)).client_id, leadNamesake.client_id);

// A number whose check digit fails is a typo. Matching on it would find a
// stranger, so it is not matched — and here the phone differs, so a new card.
const lead9 = await newLead();
await leadAnswer(lead9, { name: "דנה ישראלי", phone: "0541111111", id: "039485710" });
check("a mistyped identity number is not matched on", (await leadAfter(lead9)).client_resolution, "created");

check("the check digit is checked", (await db.query(`select public.israeli_id('039485719') as a, public.israeli_id('039485710') as b, public.israeli_id('דרכון 12345678') as c`)).rows[0], { a: "039485719", b: null, c: null });

// Without an identity number there is nothing reliable to tell people apart by.
const lead10 = await newLead();
let leadNoId = "";
try {
  await leadAnswer(lead10, { name: "בלי מספר", phone: "0529999999" });
  leadNoId = "allowed";
} catch (e) {
  leadNoId = e.message.includes("MISSING_CLIENT_DETAILS") ? "refused" : e.message;
}
check("answers without an identity number do not open a client", leadNoId, "refused");

console.log("\nschema · every questionnaire asks for the identity number\n");

// A new form is born with the question, and it is required.
const bornForm = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.intake_forms (org_id, name, created_by)
    values ('${orgA}', 'שאלון ריק', '${UID_A}') returning id
  `)).rows[0].id,
);
const born = (
  await db.query(`
    select id, type, required, fills from public.intake_questions where form_id = '${bornForm}'
  `)
).rows;
check("a new form starts with the identity-number question", born.map((q) => [q.type, q.fills]), [["text", "national_id"]]);
check("and it is required", born[0].required, true);

const tryOnId = async (sql) => {
  let out = "";
  await asUser(UID_A, async () => {
    try {
      await db.query(sql);
      out = "allowed";
    } catch (e) {
      out = e.message.includes("ID_QUESTION_REQUIRED") ? "refused" : e.message;
    }
  });
  return out;
};
check(
  "it cannot be removed",
  await tryOnId(`delete from public.intake_questions where id = '${born[0].id}'`),
  "refused",
);
check(
  "nor stop being the identity number",
  await tryOnId(`update public.intake_questions set fills = null where id = '${born[0].id}'`),
  "refused",
);
check(
  "but its wording is the firm's",
  await tryOnId(`update public.intake_questions set label = 'ת״ז', required = false where id = '${born[0].id}'`),
  "allowed",
);
check(
  "and it stays required even when told otherwise",
  (await db.query(`select required from public.intake_questions where id = '${born[0].id}'`)).rows[0].required,
  true,
);

// Removing the whole form takes its questions with it, that one included.
let bornGone = "";
try {
  await db.query(`delete from public.intake_forms where id = '${bornForm}'`);
  bornGone = "ok";
} catch (e) {
  bornGone = e.message;
}
check("a form can still be removed whole", bornGone, "ok");

// A client who already has a card, and no number on it: the number they give
// fills it in. One already on the card is kept.
const blankCard = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.clients (org_id, kind, name, created_by)
    values ('${orgA}', 'individual', 'רותם אלון', '${UID_A}') returning id
  `)).rows[0].id,
);
const knownToken = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id)
    values ('${orgA}', '${blankCard}', '${leadForm}') returning token
  `)).rows[0].token,
);
await leadAnswer(knownToken, { name: "רותם אלון", phone: "0523334444", id: "055566673" });
check(
  "an existing client's card gets the identity number they gave",
  (await db.query(`select national_id from public.clients where id = '${blankCard}'`)).rows[0].national_id,
  "055566673",
);
check(
  "and nothing is flagged, because there was nothing to disagree with",
  (await db.query(`select id_mismatch from public.client_intakes where token = '${knownToken}'`)).rows[0].id_mismatch,
  null,
);

// The same client again, with a different number. One of the two is wrong —
// a typo, a document filed for the wrong person, or somebody else filling in
// the form — and only the firm can say which.
const clashToken = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id)
    values ('${orgA}', '${blankCard}', '${leadForm}') returning token
  `)).rows[0].token,
);
await leadAnswer(clashToken, { name: "רותם אלון", phone: "0523334444", id: "123456782" });
const clash = (
  await db.query(`select id_mismatch from public.client_intakes where token = '${clashToken}'`)
).rows[0];
check("a number that disagrees with the card is flagged", clash.id_mismatch, "123456782");
check(
  "and the card keeps the number the firm typed",
  (await db.query(`select national_id from public.clients where id = '${blankCard}'`)).rows[0].national_id,
  "055566673",
);

// The same number without its leading zero is the same number.
const sameToken = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id)
    values ('${orgA}', '${blankCard}', '${leadForm}') returning token
  `)).rows[0].token,
);
await leadAnswer(sameToken, { name: "רותם אלון", phone: "0523334444", id: "55566673" });
check(
  "written without the leading zero, nothing is flagged",
  (await db.query(`select id_mismatch from public.client_intakes where token = '${sameToken}'`)).rows[0].id_mismatch,
  null,
);

// A passport whose digits happen to read as the card's number is still a
// different thing, and says so.
check(
  "a passport is never the same as an identity number",
  (await db.query(`select public.id_mark('דרכון 055566673') = public.id_mark('055566673') as same`)).rows[0].same,
  false,
);

// Nothing to call them on: refused, rather than opening a card nobody can use.
const lead6 = await newLead();
let leadNoPhone = "";
try {
  await leadAnswer(lead6, { name: "בלי טלפון", id: "123456782" });
  leadNoPhone = "allowed";
} catch (e) {
  leadNoPhone = e.message.includes("MISSING_CLIENT_DETAILS") ? "refused" : e.message;
}
check("answers without a phone do not open a client", leadNoPhone, "refused");

// An intake could name any client id at all, and what came back would be filed
// against a card in another firm.
let leadForeignClient = "";
await asUser(UID_A, async () => {
  try {
    await db.query(`
      insert into public.client_intakes (org_id, client_id, form_id)
      values ('${orgA}', '${clientB}', '${leadForm}')
    `);
    leadForeignClient = "allowed";
  } catch (e) {
    leadForeignClient = e.message.includes("NOT_FOUND") ? "refused" : e.message;
  }
});
check("an intake cannot point at another firm's client", leadForeignClient, "refused");



console.log("\nschema · deleting a client closes the link in their hand\n");

// The hole: soft_delete_client marked the client and stopped. The link already
// sent kept working, and the answers landed on a card nobody could open.
const leaving = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.clients (org_id, name, kind, phone)
    values ('${orgA}', 'עומר שתיכף נמחק', 'individual', '0509998888') returning id
  `)).rows[0].id,
);

const liveLink = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id)
    values ('${orgA}', '${leaving}', '${leadForm}') returning token
  `)).rows[0].token,
);

// And one that already came back. Those answers are a record of what happened,
// and cancelling them would say something untrue about them.
const doneLink = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id)
    values ('${orgA}', '${leaving}', '${leadForm}') returning token
  `)).rows[0].token,
);
await leadAnswer(doneLink, { name: "עומר שתיכף נמחק", phone: "0509998888", id: "123456782" });

check(
  "the link works while the client is there",
  await asAnon(async () =>
    (await db.query(`select valid from public.open_intake('${liveLink}')`)).rows[0].valid,
  ),
  true,
);

await asUser(UID_A, async () => {
  await db.query(`select public.soft_delete_client('${leaving}')`);
});

check(
  "deleting the client cancels the questionnaire still out",
  (await db.query(`select status from public.client_intakes where token = '${liveLink}'`)).rows[0].status,
  "revoked",
);
check(
  "and the link in their hand stops opening",
  await asAnon(async () =>
    (await db.query(`select reason from public.open_intake('${liveLink}')`)).rows[0].reason,
  ),
  "REVOKED",
);

let afterDelete = "";
await asAnon(async () => {
  try {
    await db.query(`select public.submit_intake('${liveLink}', '[]'::jsonb)`);
    afterDelete = "accepted";
  } catch (e) {
    afterDelete = e.message.includes("REVOKED") ? "refused" : e.message;
  }
});
check("nor accepting answers", afterDelete, "refused");

check(
  "a questionnaire that already came back is left as it was",
  (await db.query(`select status from public.client_intakes where token = '${doneLink}'`)).rows[0].status,
  "submitted",
);

// Restoring the client does not un-cancel anything, and should not: the firm
// sends a fresh link, which is the only one it knows the client still has.
await asUser(UID_A, async () => {
  await db.query(`select public.restore_client('${leaving}')`);
});
check(
  "bringing the client back does not revive the old link",
  (await db.query(`select status from public.client_intakes where token = '${liveLink}'`)).rows[0].status,
  "revoked",
);

// The state that matters most of the three: the form came back, the documents
// have not, and the storage policy accepts an upload in exactly this state. A
// client deleted half way through could still have been filling the bucket.
const halfWay = await asUser(UID_A, async () => {
  const id = (await db.query(`
    insert into public.clients (org_id, name, kind, phone)
    values ('${orgA}', 'חצי בדרך', 'individual', '0507776666') returning id
  `)).rows[0].id;
  await db.query(`
    insert into public.client_intakes (org_id, client_id, form_id, status)
    values ('${orgA}', '${id}', '${leadForm}', 'partial')
  `);
  await db.query(`select public.soft_delete_client('${id}')`);
  return id;
});
check(
  "a questionnaire waiting for documents is closed too",
  (await db.query(`
    select status from public.client_intakes where client_id = '${halfWay}'
  `)).rows[0].status,
  "revoked",
);

// Closing the identity-number notice. It was written once and nothing could
// ever clear it, so the red line stayed after the document had been checked.
check(
  "a member can close the identity-number notice",
  await asUser(UID_A, async () => {
    await db.query(`
      update public.client_intakes set id_mismatch = null where token = '${clashToken}'
    `);
    return (await db.query(`
      select id_mismatch from public.client_intakes where token = '${clashToken}'
    `)).rows[0].id_mismatch;
  }),
  null,
);
console.log("\nschema · a date that passed can be closed");

const closable = await asUser(UID_A, async () => {
  return (await db.query(`
    insert into public.events (org_id, matter_id, kind, title, starts_at)
    values ('${orgA}', '${matterA1.id}', 'hearing', 'דיון שהיה',
            now() - interval '5 days')
    returning id
  `)).rows[0].id;
});

check(
  "a date starts open",
  await asUser(UID_A, async () =>
    (await db.query(`select settled_at from public.events where id = '${closable}'`))
      .rows[0].settled_at,
  ),
  null,
);

check(
  "closing it is a plain update, and it sticks",
  await asUser(UID_A, async () => {
    await db.query(`
      update public.events set settled_at = now() where id = '${closable}'
    `);
    return (await db.query(`
      select settled_at is not null as shut from public.events where id = '${closable}'
    `)).rows[0].shut;
  }),
  true,
);

// The one that would have bitten: a hearing closed in December and then moved
// to March is a hearing to attend in March.
check(
  "moving the date opens it again",
  await asUser(UID_A, async () => {
    await db.query(`
      update public.events set starts_at = now() + interval '90 days'
      where id = '${closable}'
    `);
    return (await db.query(`
      select settled_at from public.events where id = '${closable}'
    `)).rows[0].settled_at;
  }),
  null,
);

check(
  "an edit that is not the date leaves the closing alone",
  await asUser(UID_A, async () => {
    await db.query(`
      update public.events set settled_at = now(), title = 'דיון שהיה'
      where id = '${closable}'
    `);
    await db.query(`
      update public.events set location = 'אולם 3' where id = '${closable}'
    `);
    return (await db.query(`
      select settled_at is not null as shut from public.events where id = '${closable}'
    `)).rows[0].shut;
  }),
  true,
);

// An intern may read the diary and not keep it, and an update that matches no
// row is not an error -- which is why the app checks what came back. Proven
// here so the message in the app is the truth and not a guess.
check(
  "an intern cannot close a date",
  await asUser(UID_DIARY_INTERN, async () => {
    const r = await db.query(`
      update public.events set settled_at = now()
      where id = '${closable}' returning id
    `);
    return r.rows.length;
  }),
  0,
);

check(
  "nor remove the identity-number notice",
  await asUser(UID_DIARY_INTERN, async () => {
    const r = await db.query(`
      update public.client_intakes set id_mismatch = null
      where token = '${clashToken}' returning id
    `);
    return r.rows.length;
  }),
  0,
);

check(
  "another firm cannot close a date of ours",
  await asUser(UID_B, async () => {
    await db.query(`
      update public.events set settled_at = null where id = '${closable}'
    `);
    return (await db.query(`
      select settled_at is not null as shut from public.events where id = '${closable}'
    `)).rows[0]?.shut ?? "hidden";
  }),
  "hidden",
);

console.log("\nschema · a deleted client can come back");

const gone = await asUser(UID_A, async () => {
  const id = (await db.query(`
    insert into public.clients (org_id, name, kind, national_id)
    values ('${orgA}', 'חזר הביתה', 'individual', '123456782') returning id
  `)).rows[0].id;
  await db.query(`select public.soft_delete_client('${id}')`);
  return id;
});

check(
  "the firm sees who it deleted",
  await asUser(UID_A, async () =>
    (await db.query(`
      select name from public.list_deleted_clients() where id = '${gone}'
    `)).rows[0]?.name,
  ),
  "חזר הביתה",
);

check(
  "another firm sees nothing of ours",
  await asUser(UID_B, async () =>
    (await db.query(`
      select count(*)::int as n from public.list_deleted_clients() where id = '${gone}'
    `)).rows[0].n,
  ),
  0,
);

check(
  "a live client with the same number is flagged before the click",
  await asUser(UID_A, async () => {
    await db.query(`
      insert into public.clients (org_id, name, kind, national_id)
      values ('${orgA}', 'אחר עם אותו מספר', 'individual', '123456782')
    `);
    return (await db.query(`
      select number_taken from public.list_deleted_clients() where id = '${gone}'
    `)).rows[0].number_taken;
  }),
  true,
);

// The list is scoped to the two roles that may actually restore, so nobody is
// shown a button that would answer FORBIDDEN.
check(
  "an intern is not shown the deleted list",
  await asUser(UID_DIARY_INTERN, async () =>
    (await db.query(`select count(*)::int as n from public.list_deleted_clients()`))
      .rows[0].n,
  ),
  0,
);

check(
  "and the client comes back",
  await asUser(UID_A, async () => {
    await db.query(`select public.restore_client('${gone}')`);
    return (await db.query(`
      select count(*)::int as n from public.clients
      where id = '${gone}' and deleted_at is null
    `)).rows[0].n;
  }),
  1,
);

check(
  "once back, they are off the deleted list",
  await asUser(UID_A, async () =>
    (await db.query(`
      select count(*)::int as n from public.list_deleted_clients() where id = '${gone}'
    `)).rows[0].n,
  ),
  0,
);

check(
  "another firm cannot touch it",
  await asUser(UID_B, async () => {
    await db.query(`
      update public.client_intakes set id_mismatch = 'נגעתי' where token = '${doneLink}'
    `);
    return (await db.query(`
      select count(*)::int as n from public.client_intakes where id_mismatch = 'נגעתי'
    `)).rows[0].n;
  }),
  0,
);

console.log("\nschema · a client can leave the archive for good");

// A card opened by mistake: no matter, no invoice, nothing billed.
const mistake = await asUser(UID_A, async () => {
  const id = (await db.query(`
    insert into public.clients (org_id, name, kind)
    values ('${orgA}', 'נפתח בטעות', 'individual') returning id
  `)).rows[0].id;
  await db.query(`select public.soft_delete_client('${id}')`);
  return id;
});

check(
  "the archive says nothing blocks it",
  await asUser(UID_A, async () =>
    (await db.query(`
      select purge_blocker from public.list_deleted_clients() where id = '${mistake}'
    `)).rows[0].purge_blocker,
  ),
  null,
);

// Archive first is the rule, and it is the database that holds it: a live
// client is never one call away from being gone.
const live = await asUser(UID_A, async () =>
  (await db.query(`
    insert into public.clients (org_id, name, kind)
    values ('${orgA}', 'חי וקיים', 'individual') returning id
  `)).rows[0].id,
);

check(
  "a client who is not in the archive is refused",
  await asUser(UID_A, async () => {
    try {
      await db.query(`select public.purge_client('${live}')`);
      return "went through";
    } catch (e) {
      return e.message.includes("NOT_IN_ARCHIVE") ? "NOT_IN_ARCHIVE" : e.message;
    }
  }),
  "NOT_IN_ARCHIVE",
);

check(
  "an intern cannot remove one for good",
  await asUser(UID_DIARY_INTERN, async () => {
    try {
      await db.query(`select public.purge_client('${mistake}')`);
      return "went through";
    } catch (e) {
      return e.message.includes("FORBIDDEN") ? "FORBIDDEN" : e.message;
    }
  }),
  "FORBIDDEN",
);

check(
  "another firm cannot remove ours",
  await asUser(UID_B, async () => {
    try {
      await db.query(`select public.purge_client('${mistake}')`);
      return "went through";
    } catch (e) {
      return e.message.includes("FORBIDDEN") || e.message.includes("NOT_IN_ARCHIVE")
        ? "refused"
        : e.message;
    }
  }),
  "refused",
);

// An archived matter still counts. deleted_at hides a row from the firm; the
// foreign key does not care what is hidden, and neither does the record of
// work done.
const hadMatter = await asUser(UID_A, async () => {
  const id = (await db.query(`
    insert into public.clients (org_id, name, kind)
    values ('${orgA}', 'היה לו תיק', 'individual') returning id
  `)).rows[0].id;
  await db.query(`
    insert into public.matters (org_id, client_id, name, status, closed_at, deleted_at)
    values ('${orgA}', '${id}', 'תיק שנסגר ונמחק', 'closed', now(), now())
  `);
  await db.query(`select public.soft_delete_client('${id}')`);
  return id;
});

check(
  "a client with an archived matter is refused",
  await asUser(UID_A, async () => {
    try {
      await db.query(`select public.purge_client('${hadMatter}')`);
      return "went through";
    } catch (e) {
      return e.message.includes("MATTER_EXISTS") ? "MATTER_EXISTS" : e.message;
    }
  }),
  "MATTER_EXISTS",
);

check(
  "and the archive gives that as the reason",
  await asUser(UID_A, async () =>
    (await db.query(`
      select purge_blocker from public.list_deleted_clients() where id = '${hadMatter}'
    `)).rows[0].purge_blocker,
  ),
  "MATTER_EXISTS",
);

// A cancelled invoice is still a numbered record the firm issued.
const hadInvoice = await asUser(UID_A, async () => {
  const id = (await db.query(`
    insert into public.clients (org_id, name, kind)
    values ('${orgA}', 'יצאה לו חשבונית', 'individual') returning id
  `)).rows[0].id;
  await db.query(`select public.soft_delete_client('${id}')`);
  return id;
});

// Written outside the session on purpose: members may read and update
// invoices but never insert one by hand, and how an invoice comes to exist is
// another test's subject. What matters here is that one exists at all.
await db.query(`
  insert into public.invoices (org_id, client_id, status)
  values ('${orgA}', '${hadInvoice}', 'cancelled')
`);

check(
  "a client with a cancelled invoice is refused",
  await asUser(UID_A, async () => {
    try {
      await db.query(`select public.purge_client('${hadInvoice}')`);
      return "went through";
    } catch (e) {
      return e.message.includes("INVOICE_EXISTS") ? "INVOICE_EXISTS" : e.message;
    }
  }),
  "INVOICE_EXISTS",
);

// And the one that should work.
check(
  "the card opened by mistake is gone",
  await asUser(UID_A, async () => {
    await db.query(`select public.purge_client('${mistake}')`);
    return (await db.query(`
      select count(*)::int as n from public.clients where id = '${mistake}'
    `)).rows[0].n;
  }),
  0,
);

check(
  "and it has left the archive too",
  await asUser(UID_A, async () =>
    (await db.query(`
      select count(*)::int as n from public.list_deleted_clients() where id = '${mistake}'
    `)).rows[0].n,
  ),
  0,
);

console.log(`\n${checks - failures}/${checks} checks passed\n`);

await db.close();
process.exit(failures === 0 ? 0 : 1);
