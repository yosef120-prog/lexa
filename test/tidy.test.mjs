/**
 * Tidying a typed value.
 *
 * The parcel number in a signed power of attorney came out as "4568," because
 * that is what was typed. These are the slips worth removing — and the ones
 * that must survive, because they are somebody's actual answer.
 */
import { tidy, kindFor, tidies } from "../src/lib/tidy.ts";

let failures = 0;
let checks = 0;
function check(label, actual, expected) {
  checks++;
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    failures++;
    console.error(`  FAIL  ${label}\n        expected ${JSON.stringify(expected)}\n        actual   ${JSON.stringify(actual)}`);
  } else {
    console.log(`  ok    ${label}`);
  }
}

console.log("\ntidy · a short answer\n");

check("the parcel that started this", tidy("4568,"), "4568");
check("spaces either side", tidy("  47  "), "47");
check("two spaces inside", tidy("גוש  47"), "גוש 47");
check("a comma between two numbers stays", tidy("12, 13"), "12, 13");
check("a period inside stays", tidy('חברת א.ב.ג בע"מ'), 'חברת א.ב.ג בע"מ');
check("a dash meaning none is an answer", tidy("-"), "-");
check("an em dash meaning none is an answer", tidy("—"), "—");
check("nothing stays nothing", tidy(""), "");
check("only spaces", tidy("   "), "");
check("a pasted direction mark", tidy("‏47‎"), "47");
check("a sentence keeps its words", tidy(" תוקנה נזילה בשירותים "), "תוקנה נזילה בשירותים");

console.log("\ntidy · an identity number\n");

check("hyphens and spaces", tidy("222-333 445", "national_id"), "222333445");
check("a comma at the end", tidy("039485719,", "national_id"), "039485719");
check("the leading zero stays", tidy("039485719", "national_id"), "039485719");
check("a passport keeps its letters", tidy("AB1234567", "national_id"), "AB1234567");
check("a passport written with a word", tidy(" דרכון 12345678 ", "national_id"), "דרכון 12345678");

console.log("\ntidy · a phone number\n");

check("dashes come off", tidy("052-369-8521", "phone"), "0523698521");
check("spaces come off", tidy("052 369 8521", "phone"), "0523698521");
check("brackets come off", tidy("(052)3698521", "phone"), "0523698521");
check("a country code keeps its plus", tidy("+972 52 369 8521", "phone"), "+972523698521");
check("a trailing comma", tidy("0523698521,", "phone"), "0523698521");
check("no digits at all is left alone", tidy("אין לו טלפון", "phone"), "אין לו טלפון");

console.log("\ntidy · an email address\n");

check("spaces around it", tidy("  yosef@example.com  ", "email"), "yosef@example.com");
check("a space inside it", tidy("yosef @example.com", "email"), "yosef@example.com");
check("the case is left alone", tidy("Yosef@Example.com", "email"), "Yosef@Example.com");
check("a trailing period", tidy("yosef@example.com.", "email"), "yosef@example.com");

console.log("\ntidy · done twice is done once\n");

for (const [value, kind] of [
  ["4568,", "text"],
  ["-", "text"],
  ["222-333 445", "national_id"],
  ["+972 52 369 8521", "phone"],
  ["  yosef@example.com  ", "email"],
]) {
  const once = tidy(value, kind);
  check(`${kind}: ${JSON.stringify(value)}`, tidy(once, kind), once);
}

console.log("\ntidy · which kind a question is\n");

check("a phone question", kindFor("phone"), "phone");
check("an identity question", kindFor("national_id"), "national_id");
check("an email question", kindFor("email"), "email");
check("a question about the property", kindFor(null), "text");
check("a question that fills the name", kindFor("name"), "text");


console.log("\ntidy · which answers are tidied\n");

check("a short answer", tidies("text", null), true);
check("a long answer is left as written", tidies("long_text", null), false);
check("a chosen option is the form's own wording", tidies("single_choice", null), false);
check("yes or no", tidies("yes_no", null), false);
check("a signed document is never rewritten", tidies("consent", null), false);
check("a long answer that fills the phone is still tidied", tidies("long_text", "phone"), true);

console.log("\ntidy · what is not a mistake\n");

check("a minus is a basement floor", tidy("-1"), "-1");
check("a floor written in words", tidy("קומה -1"), "קומה -1");
check("initials keep the last period", tidy("ש.ח.ר."), "ש.ח.ר.");
check("a period after a number stays", tidy("47."), "47.");
check("a number and an extension stay whole", tidy("03-5551234 שלוחה 204", "phone"), "03-5551234 שלוחה 204");
check("two numbers are not one number", tidy("052-1111111 / 054-2222222", "phone"), "052-1111111 / 054-2222222");
check("two numbers with a comma between them", tidy("052-1111111, 054-2222222", "phone"), "052-1111111, 054-2222222");
check("a note beside a number", tidy("0523698521 (של הבת)", "phone"), "0523698521 (של הבת)");
console.log(`\n${checks - failures}/${checks} checks passed\n`);
process.exit(failures > 0 ? 1 : 0);
