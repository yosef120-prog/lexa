/**
 * Filling the brackets in a document the client signs.
 *
 * The stakes are a power of attorney. A field filled with the wrong thing puts
 * a stranger's identity number, or last year's date, into a document somebody
 * signs; a field silently left out makes it read as complete when it is not.
 */
import { fillTemplate, filledText, describeFields, classify, formatDate, findBlanks, fillBlank, offerFor } from "../src/lib/template-fields.ts";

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

// The questions a seller's questionnaire actually has.
const questions = [
  { id: "name", label: "שם מלא כפי שמופיע בתעודת הזהות", type: "text", fills: "name" },
  { id: "id", label: "מספר תעודת זהות", type: "text", fills: "national_id" },
  { id: "phone", label: "טלפון נייד", type: "text", fills: "phone" },
  { id: "gush", label: "גוש", type: "text" },
  { id: "helka", label: "חלקה", type: "number" },
  { id: "street", label: "רחוב", type: "text" },
  { id: "city", label: "עיר", type: "text" },
  { id: "tz", label: "צילום תעודת זהות", type: "file" },
  { id: "rented", label: "האם הדירה מושכרת?", type: "yes_no" },
];

const source = (t) => classify(t, questions).source;

console.log("\ntemplate · what each bracket asks for\n");

// Written the way this firm actually wrote them.
check("the client's name and identity number together", source("שם הלקוחות ומספר זהות"), "client_name_and_id");
check("the lawyer, with a gershayim", source('שם העו"ד'), "lawyer");
check("the lawyer, with a proper Hebrew gershayim", source("שם העו״ד"), "lawyer");
check("a date written as a pattern", source("dd/mm/yyyy"), "date");
check("a date written in words", source("תאריך החתימה"), "date");
check("the name alone", source("שם הלקוחות"), "client_name");
check("the identity number alone", source('ת"ז'), "client_id");

// Anything else is a question in the same form, found by its label.
check("a plot number is the answer to the question called that", classify("חלקה", questions).questionId, "helka");
// "בגוש" is "גוש" wearing a prefix. Without this the firm's own wording —
// "הידועים גם כחלקה [חלקה] [בגוש]" — would not fill.
check("even when it wears a prefix", classify("בגוש", questions).questionId, "gush");
// The address of the property. A firm's own power of attorney said
// "ברחוב _______ בעיר _________", which nothing could fill because a run of
// underscores is not a field; written as brackets, each one has to find its
// own question and not the other's.
check("the street is the answer to the question called that", classify("רחוב", questions).questionId, "street");
check("and the city is its own question", classify("עיר", questions).questionId, "city");
check("a city wearing a prefix is still the city", classify("בעיר", questions).questionId, "city");
check("a street wearing a prefix is still the street", classify("ברחוב", questions).questionId, "street");

// A photograph of an identity card is not a value to put in a sentence.
check(
  "a file question is never a field's value",
  classify("נסח טאבו", [...questions, { id: "tabu", label: "נסח טאבו", type: "file" }]).source,
  "unknown",
);
check("and something nobody asks about is said to be unknown", source("שם הבנק המלווה"), "unknown");

console.log("\ntemplate · filling it in\n");

const today = new Date("2026-09-16T09:00:00Z");
const ctx = {
  questions,
  answers: { name: "יוסף כהן", id: "039485712", gush: "6355", helka: "118" },
  lawyerName: "דניאל שמעונוב",
  today,
};

const body = 'אני הח"מ, [שם הלקוחות ומספר זהות] ממנה את עוה"ד [שם העו"ד] בקשר לחלקה [חלקה] [בגוש]. ולראיה ביום [dd/mm/yyyy]';
const text = filledText(fillTemplate(body, ctx));

check(
  "the whole sentence comes out as the finished document",
  text,
  'אני הח"מ, יוסף כהן, ת.ז. 039485712 ממנה את עוה"ד דניאל שמעונוב בקשר לחלקה 118 6355. ולראיה ביום 16/09/2026',
);

// Israel's date, whatever zone the phone is set to. 22:30 in London on the
// 15th is already the 16th in Tel Aviv, and that is the day of signing.
check("the date is Israel's", formatDate(new Date("2026-09-15T22:30:00Z")), "16/09/2026");

// A firm that writes the title before the bracket, and a lawyer whose profile
// name carries the title too, must not produce it twice.
const titled = { ...ctx, lawyerName: 'עו"ד דניאל שמעונוב' };
check(
  "a title already in the sentence is not written again",
  filledText(fillTemplate('עוה"ד [שם העו"ד]', titled)),
  'עוה"ד דניאל שמעונוב',
);
// Standing on its own the bracket is the whole mention, so the title stays.
check(
  "a bracket with no title before it keeps the one in the name",
  filledText(fillTemplate('בפני [שם העו"ד]', titled)),
  'בפני עו"ד דניאל שמעונוב',
);

// Not filled yet: the client has not reached the plot questions.
const early = filledText(fillTemplate("חלקה [חלקה] בגוש [בגוש]", { ...ctx, answers: { name: "יוסף כהן" } }));
// The bracket stays, so the record shows it was blank rather than pretending
// the sentence was complete.
check("a field with nothing to put in it keeps its bracket", early, "חלקה [חלקה] בגוש [בגוש]");

// Sent to an existing client: the card knows their name even if this form does
// not ask. Not their identity number — that is never sent to the browser, since
// a forwarded link would show it to whoever it was forwarded to — so it stays
// a visible blank rather than being quietly left out of the sentence.
const fromCard = filledText(
  fillTemplate("[שם הלקוחות ומספר זהות]", {
    questions: [],
    answers: {},
    clientName: "רחל לוי",
    today,
  }),
);
check("the client card fills in the name the form does not ask", fromCard, "רחל לוי, ת.ז. [מספר זהות]");

// The screen uses this to send the client to the answer the document still
// needs, rather than leaving them to guess why the box will not tick.
const halfway = fillTemplate("[שם הלקוחות ומספר זהות]", { ...ctx, answers: { name: "יוסף כהן" } })[0];
check("a half-filled field points at the question that finishes it", halfway.questionId, "id");

// But what the client typed wins over the card: they corrected a spelling, or
// the card was opened before the number was known.
const corrected = filledText(
  fillTemplate("[שם הלקוחות]", { ...ctx, clientName: "יוסי כהן" }),
);
check("and the client's own answer wins over the card", corrected, "יוסף כהן");

check("a yes/no answer reads as a word", filledText(fillTemplate("[האם הדירה מושכרת?]", { ...ctx, answers: { rented: "yes" } })), "כן");

console.log("\ntemplate · telling the firm what will fill\n");

const described = describeFields(body + " [שם הבנק המלווה] [חלקה]", questions);
check("each bracket is listed once", described.length, 6);
check("and the one nothing can fill is marked", described.find((d) => d.token === "שם הבנק המלווה")?.source, "unknown");

console.log("");
console.log("template · a hole drawn for a pen");
console.log("");

// The sentence as the firm wrote it, for paper. Nothing filled the two lines,
// and a client signed a power of attorney with no address in it.
const penLines = "בקשר למקרקעין ברחוב ______ בעיר ____ הידועים גם כחלקה [חלקה]";
const holes = findBlanks(penLines);
check("both pen lines are found", holes.length, 2);
check("the word before the first one names it", holes[0].suggestion, "רחוב");
check("and before the second one too", holes[1].suggestion, "עיר");
check("the context says which blank this is", holes[0].context.includes("ברחוב ______ בעיר"), true);

// One click, and the only thing that changed is the hole.
const mended = fillBlank(fillBlank(penLines, holes[1], holes[1].suggestion), holes[0], holes[0].suggestion);
check("filling both leaves the sentence otherwise untouched", mended, "בקשר למקרקעין ברחוב [רחוב] בעיר [עיר] הידועים גם כחלקה [חלקה]");
check("and then there is nothing left to fill", findBlanks(mended).length, 0);

// A bracket already in the text is not a hole, and neither is prose.
check("a bracket is not a blank", findBlanks("[שם הלקוחות ומספר זהות]").length, 0);
check("underscores inside a bracket are part of it", findBlanks("[___]").length, 0);
check("three dots are an ellipsis", findBlanks("ולא עמד בכך...").length, 0);
check("a dash is punctuation", findBlanks("התמורה — כפי שהוסכם").length, 0);

// A line to sign on is complete as it is. Warning about it for good would
// teach the firm to ignore the warning.
check("a signature line is left alone", findBlanks("חתימה: ______").length, 0);
check("and so is one that names whose it is", findBlanks("חתימת הלקוח: ______").length, 0);

// A word that stands before a blank without naming it gets no button.
const undersigned = findBlanks('אני הח"מ ______ מצהיר');
check("the undersigned is reported", undersigned.length, 1);
check("with nothing to click", undersigned[0].suggestion, null);

// Two addresses in one document would both read the same answer.
const twice = findBlanks("ברחוב ______ בתל אביב, וברחוב ______ בחיפה");
check("the same name twice is nobody answer in particular", twice.length, 2);
check("so neither is offered in one click", [twice[0].suggestion, twice[1].suggestion], [null, null]);
check("a name already bracketed is not offered again", findBlanks("[רחוב] וברחוב ______")[0].suggestion, null);

// The date fills itself once it is a bracket, which is the point of saying so.
check("a date line suggests the date", findBlanks("תאריך: ______")[0].suggestion, "תאריך");
check("and as a bracket it fills from today", classify("תאריך", questions).source, "date");


// A word lifted out of a sentence can land on a question that merely shares a
// word with it. Filling it would put "כן" where a flat number belongs, and a
// signed document would read as though somebody had meant it.
check("a loose match is not offered in one click", offerFor("דירה", questions).ok, false);
check("and the firm is told which question it would have read", offerFor("דירה", [{ id: "own", label: "האם הדירה רשומה על שמך?", type: "yes_no" }]).reads, "האם הדירה רשומה על שמך?");
check("a number would have read the identity number", offerFor("מספר", questions).ok, false);
check("a question called exactly that is offered", offerFor("רחוב", questions).ok, true);
check("a street wearing a prefix too", offerFor("ברחוב", questions).ok, true);
check("a name nothing answers yet is offered, and asks for a question", offerFor("קומה", questions).ok, true);
check("and so is the date, which fills itself", offerFor("תאריך", questions).ok, true);
check("and the client's own name", offerFor("שם הלקוחות", questions).ok, true);

console.log(`\n${checks - failures}/${checks} checks passed\n`);
process.exit(failures === 0 ? 0 : 1);
