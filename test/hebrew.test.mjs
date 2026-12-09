/**
 * Hebrew on screen: counting, and the name to greet somebody by.
 */
import { count, firstName } from "../src/lib/hebrew.ts";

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

console.log("\nhebrew · counting\n");

check("one drops the numeral", count(1, "תיק אחד", "תיקים"), "תיק אחד");
check("two keeps it", count(2, "תיק אחד", "תיקים"), "2 תיקים");
check("none keeps it", count(0, "תיק אחד", "תיקים"), "0 תיקים");

console.log("\nhebrew · the name to greet by\n");

// What was on the dashboard: an Israeli lawyer signs their own name with the
// title in front of it, and the greeting read "בוקר טוב, עו״ד".
check("a title is stepped over", firstName("עו״ד דניאל שמעונוב"), "דניאל");
check("written with straight quotes too", firstName('עו"ד דניאל שמעונוב'), "דניאל");
check("and the longer spelling", firstName('עוה"ד דניאל שמעונוב'), "דניאל");
check("and without any mark at all", firstName("עוד דניאל שמעונוב"), "דניאל");
check("two titles, both stepped over", firstName("עו״ד פרופ׳ דניאל שמעונוב"), "דניאל");
check("a doctor", firstName("ד״ר רותם אלון"), "רותם");
check("an accountant", firstName("רו״ח מיכל לוי"), "מיכל");
check("a plain name is left alone", firstName("דניאל שמעונוב"), "דניאל");
check("one word is that word", firstName("דניאל"), "דניאל");

// The trap in the obvious rule: a name with an apostrophe in it is a name.
check("a first name with a geresh survives", firstName("ג׳ורג׳ חלבי"), "ג׳ורג׳");
check("and on its own", firstName("ז׳אק"), "ז׳אק");

// A title and nothing else is still better than greeting nobody.
check("a title alone is used rather than dropped", firstName("עו״ד"), "עו״ד");

check("nothing stored, nobody named", firstName(undefined), undefined);
check("an empty name, nobody named", firstName("   "), undefined);

console.log(`\n${checks - failures}/${checks} checks passed\n`);
process.exit(failures === 0 ? 0 : 1);
