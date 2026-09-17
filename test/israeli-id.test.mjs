/**
 * Israeli identity numbers.
 *
 * Must agree with public.israeli_id in the database: a number the form accepts
 * and the matching ignores would open a second card for the same client.
 */
import { israeliId, idProblem } from "../src/lib/israeli-id.ts";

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

console.log("\nidentity numbers · valid or not\n");

// The same cases the schema test gives the database.
check("a valid number", israeliId("039485719"), "039485719");
check("a wrong check digit", israeliId("039485710"), null);
check("without the leading zero", israeliId("39485719"), "039485719");
check("with hyphens and spaces", israeliId("222-333 445"), "222333445");
check("a passport is not an identity number", israeliId("דרכון 12345678"), null);
check("all zeros is not a number", israeliId("000000000"), null);
check("ten digits is too many", israeliId("1234567820"), null);

console.log("\nidentity numbers · what the client is told\n");

check("nothing typed, nothing said", idProblem("", true), null);
check("still typing, nothing said", idProblem("0394", false), null);
check("letters are said at once", idProblem("03a", false), "מספר זהות מכיל ספרות בלבד.");
check("nine digits and wrong is said at once", idProblem("039485710", false) !== null, true);
check("short and finished is checked", idProblem("39485719", true), null);
check("a valid one says nothing", idProblem("039485719", false), null);

console.log(`\n${checks - failures}/${checks} checks passed\n`);
process.exit(failures === 0 ? 0 : 1);
