/**
 * Counting things in Hebrew.
 *
 * A screen that says "1 משתמשים" reads as a translation, and a lawyer notices.
 * One takes the singular and drops the numeral entirely — "משתמש אחד", not
 * "1 משתמש" — which is the case every list hits on its first day and the one
 * that a plain interpolation always gets wrong.
 *
 * Two upward is left alone: "2 תיקים" is how a number is read off a screen,
 * and the literary "שני תיקים" would need the noun's gender to be carried
 * around for no gain in a count.
 */
export function count(n: number, one: string, many: string): string {
  return n === 1 ? one : `${n} ${many}`;
}

/**
 * The name to greet somebody by.
 *
 * Taking the first word of the stored name read the dashboard "בוקר טוב, עו״ד":
 * an Israeli lawyer writes the title into their own name, and the title is the
 * first word. So a leading title is stepped over.
 *
 * Matched on the letters alone, with the quote marks and the full stop taken
 * out, because the same title is written four ways — עו"ד, עו״ד, עוה"ד, עוד —
 * and all four are the same word. The list is short and closed on purpose: a
 * rule like "a word with an apostrophe in it is a title" would eat ג'ורג'.
 */
const TITLES = new Set([
  "עוד", "עוהד", "דר", "פרופ", "רוח", "מר", "גב", "הרב", "שופט", "כבוד", "אדו",
]);

export function firstName(full: string | undefined | null): string | undefined {
  const words = (full ?? "").trim().split(/\s+/).filter(Boolean);
  const plain = (w: string) => w.replace(/[""'.׳״]/g, "");
  // Stepped over one at a time: "עו״ד פרופ׳ דניאל" is a real way to sign.
  let i = 0;
  while (i < words.length - 1 && TITLES.has(plain(words[i]))) i++;
  return words[i] || undefined;
}
