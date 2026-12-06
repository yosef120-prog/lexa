import { israeliId } from "@/lib/israeli-id";
import { Field } from "@/components/ui";

/**
 * An identity or company number, with its check digit read as it is typed.
 *
 * A warning, never a block. A passport, a document from before the number was
 * nine digits, a foreign company: none of them carry an Israeli check digit,
 * and the person holding the document is the one who knows. But a mistyped
 * number is a card no returning questionnaire can ever match and a card a
 * conflict check quietly misses, so the slip has to be visible while it is
 * still being made rather than months later.
 */
export function NationalIdField({
  kind,
  value,
  onChange,
  hint,
}: {
  kind: "individual" | "company";
  value: string;
  onChange: (value: string) => void;
  hint: string;
}) {
  // An identity number and a company number carry the same check digit, so
  // one test reads either.
  const wrong = value.trim().length > 0 && !israeliId(value);

  return (
    <div className="flex flex-col gap-1.5">
      <Field
        label={kind === "individual" ? "תעודת זהות" : "ח.פ."}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        dir="ltr"
        hint={hint}
      />
      {wrong && (
        <span className="text-xs font-semibold text-warning">
          המספר הזה לא עובר את בדיקת ספרת הביקורת. אפשר לשמור אותו בכל זאת — אבל אם נפלה
          כאן טעות, שאלון שיחזור עם המספר הנכון לא יימצא לכרטיס הזה, וייפתח כרטיס כפול.
        </span>
      )}
    </div>
  );
}
