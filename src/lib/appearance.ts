import { useSyncExternalStore } from "react";

/**
 * How the product looks, decided by the person looking at it.
 *
 * Kept out of the database on purpose. A screen that is too small to read is
 * too small to read right now, on this machine, and a preference that needs a
 * round trip to the server before it applies is a preference that flickers.
 * It is written to this browser and applied before the first paint.
 *
 * Everything here lands as an attribute on <html>, and the stylesheet does the
 * rest. No component reads these values, which is what keeps the whole feature
 * to one file and one block of CSS.
 */

export type Theme = "light" | "dark" | "system";
export type FontChoice = "default" | "heebo" | "rubik";
export type SizeChoice = "normal" | "large" | "xlarge";

export type Appearance = {
  theme: Theme;
  font: FontChoice;
  size: SizeChoice;
  /** Black on white, or white on black. For a screen read in daylight. */
  contrast: boolean;
  /** Every link underlined, not only the ones under the mouse. */
  underlineLinks: boolean;
  /** No fades, no sliding. */
  stopMotion: boolean;
};

export const DEFAULTS: Appearance = {
  // Light, not "follow the machine". Following would hand the dark ground to
  // every client who opens a questionnaire on a phone set to dark, without
  // anybody having chosen it. The machine is an option, one press away.
  theme: "light",
  font: "default",
  size: "normal",
  contrast: false,
  underlineLinks: false,
  stopMotion: false,
};

const KEY = "lexa.appearance";

export const THEME_LABEL: Record<Theme, string> = {
  system: "לפי המחשב",
  light: "בהיר",
  dark: "כהה",
};

export const FONT_LABEL: Record<FontChoice, string> = {
  default: "אסיסטנט (ברירת מחדל)",
  heebo: "הֶבּוֹ — אותיות רחבות",
  rubik: "רוביק — עגול וברור",
};

export const SIZE_LABEL: Record<SizeChoice, string> = {
  normal: "רגיל",
  large: "גדול",
  xlarge: "גדול מאוד",
};

function read(): Appearance {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULTS;
    const saved = JSON.parse(raw) as Partial<Appearance>;
    // Spread over the defaults rather than trusting the shape: a setting added
    // after somebody saved theirs must not arrive as undefined.
    return { ...DEFAULTS, ...saved };
  } catch {
    return DEFAULTS;
  }
}

let current: Appearance = DEFAULTS;
const listeners = new Set<() => void>();

/** The Google Fonts stylesheet for a face, fetched the first time it is asked
 *  for. Loading all three up front would slow every visit for a choice almost
 *  nobody changes. */
const FONT_HREF: Record<Exclude<FontChoice, "default">, string> = {
  heebo: "https://fonts.googleapis.com/css2?family=Heebo:wght@400;500;600;700&display=swap",
  rubik: "https://fonts.googleapis.com/css2?family=Rubik:wght@400;500;600;700&display=swap",
};

function ensureFont(font: FontChoice) {
  if (font === "default") return;
  const id = `font-${font}`;
  if (document.getElementById(id)) return;
  const link = document.createElement("link");
  link.id = id;
  link.rel = "stylesheet";
  link.href = FONT_HREF[font];
  document.head.appendChild(link);
}

const darkQuery = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function apply(a: Appearance) {
  const root = document.documentElement;
  const dark = a.theme === "dark" || (a.theme === "system" && Boolean(darkQuery?.matches));
  root.dataset.theme = dark ? "dark" : "light";
  root.dataset.font = a.font;
  root.dataset.size = a.size;
  root.dataset.contrast = a.contrast ? "on" : "off";
  root.dataset.links = a.underlineLinks ? "underline" : "normal";
  root.dataset.motion = a.stopMotion ? "off" : "on";
  // So the browser's own widgets -- scrollbars, form controls, the window
  // frame on some systems -- match the page instead of fighting it.
  root.style.colorScheme = dark ? "dark" : "light";
  ensureFont(a.font);
}

/** Called once, as early as the bundle runs. */
export function startAppearance(): void {
  current = read();
  apply(current);
  // Following the machine means following it when it changes, which is what
  // happens at sunset on a phone set to switch by itself.
  darkQuery?.addEventListener("change", () => {
    if (current.theme === "system") apply(current);
  });
}

export function setAppearance(patch: Partial<Appearance>): void {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // A browser with storage switched off still gets the change for this
    // visit. Losing it on reload is better than refusing to apply it.
  }
  apply(current);
  listeners.forEach((l) => l());
}

export function resetAppearance(): void {
  setAppearance(DEFAULTS);
}

/** True when anything has been moved off the default -- what the reset button
 *  needs to know, and the little mark on the accessibility button. */
export function isChanged(a: Appearance): boolean {
  return (Object.keys(DEFAULTS) as (keyof Appearance)[]).some((k) => a[k] !== DEFAULTS[k]);
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => DEFAULTS,
  );
}
