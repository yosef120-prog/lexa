/**
 * Taking the stray keystrokes off a value before it becomes a document.
 *
 * Somebody typing a parcel number on a phone writes "4568," — the comma was
 * for the next field, which is on the next line. Nothing downstream minds: the
 * database matches a client by digits alone. But the power of attorney quotes
 * the answer into a sentence the client signs, and "חלקה 4568, בגוש 47" is a
 * sentence with a typo in it, in a document nobody can correct afterwards.
 *
 * So the value is tidied where it is typed, in front of the person who typed
 * it, before anything quotes it.
 *
 * Pure, idempotent, and imports nothing: the client's form and the firm's own
 * screens both use it, and the client's side must not reach into the firm's
 * modules.
 */

/** What kind of value this is — a phone number is not tidied like a parcel. */
export type TidyKind = "text" | "national_id" | "phone" | "email";

/**
 * Invisible characters that arrive with a paste and change nothing anybody can
 * see: direction marks, a zero-width space, a soft hyphen. In a document they
 * are a comparison that fails for no visible reason.
 */
const INVISIBLE = /[​-‏‪-‮⁦-⁩­﻿]/g;

/**
 * Punctuation that only ever arrives at an edge by accident. Not the period
 * inside "ת.ז", not the comma inside "12, 13" — only what sits outside the
 * value, where it was meant to separate this answer from the next one.
 */
const EDGE = /^[\s,;:.·、，–—-]+|[\s,;:.·、，–—-]+$/g;

/** True once there is something for the punctuation to be attached to. */
const hasSubstance = (text: string) => /[\p{L}\p{N}]/u.test(text);

export function tidy(raw: string, kind: TidyKind = "text"): string {
  const base = raw.replace(INVISIBLE, "");

  if (kind === "email") {
    // An address has no spaces in it, anywhere, so a space is always a slip.
    const packed = base.replace(/\s+/g, "");
    return hasSubstance(packed) ? packed.replace(EDGE, "") : base.trim();
  }

  if (kind === "phone") {
    // The dashes and brackets people write a number with. Kept only as the
    // leading plus, which says which country.
    const digits = base.replace(/\D/g, "");
    if (!digits) return base.trim();
    return base.trim().startsWith("+") ? `+${digits}` : digits;
  }

  const single = base.replace(/\s+/g, " ").trim();

  if (kind === "national_id") {
    // A passport keeps whatever is printed in it — letters included — because
    // the person holding the document is the one who knows how it reads. An
    // identity or company number is digits, and the leading zero is part of
    // it.
    const bare = single.replace(/[\s,;.\-–/]/g, "");
    return /^\d+$/.test(bare) ? bare : single;
  }

  // A value that is nothing but punctuation was meant that way: a dash in an
  // answer box is how somebody says "none". Tidying it to empty would delete
  // their answer and then ask them for it again.
  return hasSubstance(single) ? single.replace(EDGE, "") : single;
}

/** What a question's answer should be tidied as, from what it fills in. */
export function kindFor(fills: string | null | undefined): TidyKind {
  if (fills === "phone") return "phone";
  if (fills === "email") return "email";
  if (fills === "national_id") return "national_id";
  return "text";
}

/**
 * Whether a typed answer is tidied at all.
 *
 * A long answer is not: it is paragraphs, and collapsing its line breaks into
 * spaces would rewrite what somebody wrote. A chosen option is not either —
 * the wording is the form's own. What is tidied is a value meant to sit in a
 * sentence: a short answer, a number, a way to reach somebody.
 */
export function tidies(type: string, fills?: string | null): boolean {
  if (fills === "phone" || fills === "email" || fills === "national_id") return true;
  return type === "text";
}
