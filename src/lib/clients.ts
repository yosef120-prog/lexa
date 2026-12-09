import { supabase } from "@/lib/supabase";
import { describeDbError } from "@/lib/errors";
import { tidy } from "@/lib/tidy";

export type Client = {
  id: string;
  kind: "individual" | "company";
  name: string;
  national_id: string | null;
  phone: string | null;
  email: string | null;
  created_at: string;
};

export type ConflictHit = {
  match_id: string;
  match_name: string;
  national_id: string | null;
  matched_on: "national_id" | "name";
  /** "client", or "party_opposing" / "party_client" / "party_other". */
  source: string;
  /** Set when the match is a party: which matter it appears in. */
  matter_ref: number | null;
  matter_name: string | null;
};

export async function listClients(): Promise<Client[]> {
  const { data, error } = await supabase
    .from("clients")
    .select("id, kind, name, national_id, phone, email, created_at")
    .order("created_at", { ascending: false });
  if (error) throw new Error(describeDbError(error));
  return data ?? [];
}

/**
 * Runs the search and records that it happened, in one database call. The
 * record is written even when nothing is found — that is the case worth being
 * able to prove later.
 */
export async function runConflictCheck(
  name: string,
  nationalId: string,
): Promise<ConflictHit[]> {
  const { data, error } = await supabase.rpc("run_conflict_check", {
    p_name: name || null,
    p_national_id: nationalId || null,
  });
  if (error) {
    if (error.message.includes("NOTHING_TO_CHECK")) {
      throw new Error("צריך שם או מספר זהות כדי לבדוק.");
    }
    throw new Error(describeDbError(error));
  }
  return (data ?? []) as ConflictHit[];
}

export async function createClient(input: {
  org_id: string;
  kind: "individual" | "company";
  name: string;
  national_id: string;
  phone: string;
  email: string;
}): Promise<void> {
  const { error } = await supabase.from("clients").insert({
    org_id: input.org_id,
    kind: input.kind,
    name: tidy(input.name),
    // Tidied here rather than in each form, because every way a card is
    // written reaches the table through this one line — and the identity
    // number a card holds is quoted into documents the client signs.
    national_id: tidy(input.national_id, "national_id") || null,
    phone: tidy(input.phone, "phone") || null,
    email: tidy(input.email, "email") || null,
  });
  if (error) throw new Error(describeDbError(error));
}

/**
 * Correcting a client's details.
 *
 * The national id is generated-column backed for conflict checks, so changing
 * it changes what future checks match on — which is the point: a typo in an
 * id is exactly the kind of thing that makes a conflict check quietly useless.
 */
export async function updateClient(
  id: string,
  patch: {
    kind: "individual" | "company";
    name: string;
    national_id: string;
    phone: string;
    email: string;
  },
): Promise<void> {
  const { error } = await supabase
    .from("clients")
    .update({
      kind: patch.kind,
      name: tidy(patch.name),
      national_id: tidy(patch.national_id, "national_id") || null,
      phone: tidy(patch.phone, "phone") || null,
      email: tidy(patch.email, "email") || null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(describeDbError(error));
}

const DELETE_TROUBLE: Record<string, string> = {
  NOT_FOUND: "הלקוח כבר נמחק.",
  FORBIDDEN: "רק בעלים או עורך דין יכולים למחוק לקוח.",
  // The database refuses this deliberately — a client with a live file is not
  // something to lose by accident. Until this line existed the refusal reached
  // the screen as an untranslated database error, so a correct decision looked
  // like a broken button.
  HAS_OPEN_MATTERS: "ללקוח יש תיק פתוח. סגור או מחק את התיק, ואז אפשר למחוק אותו.",
  NO_ORG: "אינך משויך למשרד. התחבר מחדש ונסה שוב.",
};

/**
 * Marking a client deleted.
 *
 * Not a removal: matters, invoices and audit entries still point at them, and
 * a law firm's record of who it acted for is not something to erase. The
 * client stops appearing; everything that happened stays true.
 */
export async function softDeleteClient(id: string): Promise<void> {
  const { error } = await supabase.rpc("soft_delete_client", { p_client_id: id });
  if (error) {
    const named = Object.keys(DELETE_TROUBLE).find((k) => error.message.includes(k));
    throw new Error(named ? DELETE_TROUBLE[named] : describeDbError(error));
  }
}

/** A client who was deleted, as the undo list shows them. */
export type DeletedClient = {
  id: string;
  name: string;
  national_id: string | null;
  phone: string | null;
  deleted_at: string;
  matter_count: number;
  /** Somebody live already holds this identity number. */
  number_taken: boolean;
};

/**
 * Who has been deleted.
 *
 * A function and not a select, because a deleted client is invisible to the
 * read policy by design -- that is what the delete does.
 *
 * An empty list on failure rather than a thrown error: this is the quiet
 * section at the bottom of the screen, and a firm with nothing deleted and a
 * firm whose database has not been updated yet should both just see the
 * clients they have.
 */
export async function listDeletedClients(): Promise<DeletedClient[]> {
  const { data, error } = await supabase.rpc("list_deleted_clients");
  if (error) {
    console.warn("deleted clients unavailable", error);
    return [];
  }
  return (data ?? []) as DeletedClient[];
}

/** The way back. In the database since the deletes were written, and until
 *  now nothing ever called it. */
export async function restoreClient(id: string): Promise<void> {
  const { error } = await supabase.rpc("restore_client", { p_client_id: id });
  if (error) {
    if (error.message.includes("NOT_FOUND")) {
      throw new Error("הלקוח כבר חזר לרשימה.");
    }
    if (error.message.includes("FORBIDDEN")) {
      throw new Error("רק בעל המשרד או עורך דין יכולים להחזיר לקוח.");
    }
    throw new Error(describeDbError(error));
  }
}
