/**
 * Israeli identity numbers.
 *
 * The same rule the database applies in public.israeli_id, so the form cannot
 * accept a number the matching then ignores. A typo in the identity number is
 * the one mistake that quietly opens a second card for the same person, which
 * is why it is caught while the client is still typing.
 *
 * Imports nothing: the client's screen uses it.
 */

/** The number as nine digits, or null when it is not a valid one. */
export function israeliId(text: string | null | undefined): string | null {
  if (!text) return null;
  const v = text.replace(/[\s-]/g, "");
  // Nothing but digits. "דרכון 12345678" has digits in it and a one-in-ten
  // chance of passing the check by accident.
  if (!/^\d{5,9}$/.test(v)) return null;
  const padded = v.padStart(9, "0");
  if (padded === "000000000") return null;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const d = Number(padded[i]) * (i % 2 === 0 ? 1 : 2);
    sum += d > 9 ? d - 9 : d;
  }
  return sum % 10 === 0 ? padded : null;
}

/**
 * What is wrong with what has been typed so far, or null if nothing is — yet.
 *
 * Silent while the number is still being typed: complaining at the third digit
 * teaches people to ignore the message.
 */
export function idProblem(text: string, finished: boolean): string | null {
  const v = text.replace(/[\s-]/g, "");
  if (!v) return null;
  if (!/^\d+$/.test(v)) return "מספר זהות מכיל ספרות בלבד.";
  if (v.length > 9) return "מספר זהות הוא עד 9 ספרות.";
  if (!finished && v.length < 9) return null;
  return israeliId(v) ? null : "מספר הזהות לא תקין. בדוק שוב את הספרות, כולל ספרת הביקורת שבסוף.";
}

/** Written into the answer so the card says what kind of number it is. */
export const PASSPORT_PREFIX = "דרכון ";
