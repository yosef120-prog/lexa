import { useState } from "react";
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
} from "react";

export function Button({
  children,
  variant = "primary",
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost";
}) {
  const base =
    "inline-flex items-center justify-center rounded-md px-4 py-2.5 text-sm font-semibold " +
    "transition-colors disabled:cursor-not-allowed disabled:opacity-60 " +
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";
  // One filled button per decision. Five of them in a row is five things
  // shouting the same way, and the eye picks none of them.
  const look =
    variant === "primary"
      ? "bg-brand text-white hover:bg-brand-dark"
      : variant === "secondary"
        ? "border border-brand/35 bg-brand/5 text-brand hover:bg-brand/10"
        : "text-ink-soft hover:bg-rule/50";
  return (
    <button type="button" className={`${base} ${look} ${className}`} {...rest}>
      {children}
    </button>
  );
}

export function Field({
  label,
  hint,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold">{label}</span>
      <input
        className="rounded-md border border-rule bg-surface px-3 py-2.5 text-base
                   outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
        {...rest}
      />
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </label>
  );
}

/**
 * A password, with the eye that shows it.
 *
 * Typing a password you cannot see is the one place in this app where a typo
 * costs a locked account and a trip through the mailbox. On a phone keyboard,
 * in a language written the other way, it costs it often.
 */
export function PasswordField({
  label,
  hint,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
  const [shown, setShown] = useState(false);
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold">{label}</span>
      <div className="relative">
        <input
          // Only the browser's own masking changes. The autofill hint stays
          // whatever the screen passed, so a password manager still fills it.
          type={shown ? "text" : "password"}
          className="w-full rounded-md border border-rule bg-surface px-3 py-2.5 pe-12 text-base
                     outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
          {...rest}
        />
        <button
          type="button"
          onClick={() => setShown((v) => !v)}
          aria-pressed={shown}
          aria-label={shown ? "הסתר את הסיסמה" : "הצג את הסיסמה"}
          title={shown ? "הסתר את הסיסמה" : "הצג את הסיסמה"}
          className="absolute inset-y-0 end-0 flex w-12 items-center justify-center rounded-md
                     text-ink-soft hover:text-ink focus-visible:outline-2
                     focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          <EyeIcon crossed={shown} />
        </button>
      </div>
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </label>
  );
}

/** An eye, struck through once the password is on screen. */
function EyeIcon({ crossed }: { crossed: boolean }) {
  return (
    <svg
      aria-hidden
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z" />
      <circle cx="12" cy="12" r="2.6" />
      {crossed && <path d="M4 20 20 4" />}
    </svg>
  );
}

/** `id` so a card can be linked to and scrolled to; nothing else needs it. */
export function Card({
  children,
  className = "",
  id,
}: {
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <div
      id={id}
      className={`rounded-xl border border-rule/70 bg-surface p-6 shadow-card ${className}`}
    >
      {children}
    </div>
  );
}

/** Errors say what went wrong, in the user's language, with no apology. */
export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p
      className="rounded-md bg-danger/10 px-3 py-2 text-sm text-danger"
      role="alert"
    >
      {children}
    </p>
  );
}
