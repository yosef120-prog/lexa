import {
  FONT_LABEL,
  SIZE_LABEL,
  THEME_LABEL,
  isChanged,
  resetAppearance,
  setAppearance,
  useAppearance,
  type FontChoice,
  type SizeChoice,
  type Theme,
} from "@/lib/appearance";

/**
 * Every appearance control there is, in one place.
 *
 * Used twice: in the firm's settings, where somebody goes to decide how the
 * product looks for good, and in the floating accessibility panel, where
 * somebody is struggling right now and should not have to find a screen
 * first. Two entrances, one set of switches, no chance of them drifting apart.
 */
export function AppearanceControls({ compact = false }: { compact?: boolean }) {
  const a = useAppearance();

  return (
    <div className="flex flex-col gap-4">
      <Choice
        label="גודל הכתב"
        value={a.size}
        options={["normal", "large", "xlarge"] as SizeChoice[]}
        labelOf={(v) => SIZE_LABEL[v]}
        onPick={(size) => setAppearance({ size })}
        compact={compact}
      />

      <Choice
        label="תצוגה"
        value={a.theme}
        options={["system", "light", "dark"] as Theme[]}
        labelOf={(v) => THEME_LABEL[v]}
        onPick={(theme) => setAppearance({ theme })}
        compact={compact}
      />

      <Choice
        label="גופן"
        value={a.font}
        options={["default", "heebo", "rubik"] as FontChoice[]}
        labelOf={(v) => FONT_LABEL[v]}
        onPick={(font) => setAppearance({ font })}
        compact={compact}
        stacked
      />

      <div className="flex flex-col gap-2">
        <Switch
          label="ניגודיות גבוהה"
          hint="שחור על לבן, בלי גוונים באמצע."
          on={a.contrast}
          onChange={(contrast) => setAppearance({ contrast })}
        />
        <Switch
          label="קו מתחת לקישורים"
          hint="כדי שלא צריך לרחף כדי לדעת מה לחיץ."
          on={a.underlineLinks}
          onChange={(underlineLinks) => setAppearance({ underlineLinks })}
        />
        <Switch
          label="עצירת תנועה"
          hint="בלי מעברים ובלי דהייה."
          on={a.stopMotion}
          onChange={(stopMotion) => setAppearance({ stopMotion })}
        />
      </div>

      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted">
          ההעדפה נשמרת בדפדפן הזה, וחלה על כל המסכים.
        </p>
        <button
          type="button"
          disabled={!isChanged(a)}
          onClick={resetAppearance}
          className="flex min-h-11 shrink-0 items-center text-xs font-semibold text-brand
                     underline underline-offset-2 disabled:text-muted disabled:no-underline"
        >
          החזר לברירת מחדל
        </button>
      </div>
    </div>
  );
}

/**
 * A row of buttons rather than a dropdown.
 *
 * A dropdown hides the options until you open it, and asks for a press, a
 * read and a second press. These are three choices that change the screen the
 * moment you touch them, which is the whole point: you see the answer instead
 * of imagining it.
 */
function Choice<T extends string>({
  label,
  value,
  options,
  labelOf,
  onPick,
  compact,
  stacked = false,
}: {
  label: string;
  value: T;
  options: T[];
  labelOf: (v: T) => string;
  onPick: (v: T) => void;
  compact?: boolean;
  stacked?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold text-ink-soft">{label}</span>
      <div
        role="radiogroup"
        aria-label={label}
        className={`flex gap-1.5 ${stacked ? "flex-col" : "flex-wrap"}`}
      >
        {options.map((o) => {
          const here = o === value;
          return (
            <button
              key={o}
              type="button"
              role="radio"
              aria-checked={here}
              onClick={() => onPick(o)}
              className={`flex min-h-11 items-center justify-center rounded-md border px-3
                          text-sm font-semibold transition-colors ${
                            here
                              ? "border-brand bg-brand/10 text-brand"
                              : "border-rule-strong text-ink-soft hover:bg-ground"
                          } ${compact || stacked ? "" : "flex-1"}`}
            >
              {labelOf(o)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Switch({
  label,
  hint,
  on,
  onChange,
}: {
  label: string;
  hint: string;
  on: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-2.5">
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-1 h-5 w-5 shrink-0 accent-[var(--color-brand,#0e6e6e)]"
      />
      <span className="flex flex-col">
        <span className="text-sm font-semibold">{label}</span>
        <span className="text-xs text-muted">{hint}</span>
      </span>
    </label>
  );
}
