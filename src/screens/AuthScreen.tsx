import { useState, type FormEvent, type ReactNode } from "react";
import { supabase } from "@/lib/supabase";
import { EntryFrame } from "@/components/entry-frame";
import { Button, Card, ErrorNote, Field } from "@/components/ui";

/** Supabase returns English; lawyers using this deserve Hebrew that says what to do. */
function translateAuthError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("invalid login credentials")) return "אימייל או סיסמה שגויים.";
  if (m.includes("already registered")) return "האימייל הזה כבר רשום. נסה להתחבר.";
  if (m.includes("password should be at least")) return "הסיסמה קצרה מדי — לפחות 6 תווים.";
  if (m.includes("email address") && m.includes("invalid")) return "כתובת האימייל אינה תקינה.";
  if (m.includes("email not confirmed")) return "האימייל עוד לא אומת. בדוק את תיבת הדואר.";
  return message;
}

export function AuthScreen({
  /**
   * Signing in, unless somebody was sent here to join a firm. Opening an
   * account happens once in a working life; signing in happens every week,
   * and the person doing it should not have to notice they are on the wrong
   * form before they can start.
   */
  initialMode = "signin",
  /** An invitation, shown above the form so the address being asked for makes sense. */
  notice,
}: {
  initialMode?: "signin" | "signup";
  notice?: ReactNode;
} = {}) {
  const [mode, setMode] = useState<"signin" | "signup" | "forgot">(initialMode);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmSent, setConfirmSent] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);

    try {
      if (mode === "forgot") {
        // The link has to come back to this deployment, under its own path:
        // the site does not sit at a domain root, and a reset that lands on a
        // 404 is a reset that did not happen.
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}${import.meta.env.BASE_URL}`,
        });
        if (error) throw error;
        setResetSent(true);
      } else if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: { data: { full_name: fullName } },
        });
        if (error) throw error;
        // With email confirmation on, signUp succeeds but returns no session.
        // Say so plainly instead of leaving a dead-looking form.
        if (!data.session) setConfirmSent(true);
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
    } catch (e) {
      setError(translateAuthError(e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  if (resetSent) {
    return (
      <EntryFrame>
        <Card className="flex flex-col gap-3">
          <h1 className="font-display text-2xl font-bold">נשלח קישור לאיפוס</h1>
          <p className="text-base leading-relaxed text-ink-soft">
            אם קיים חשבון עבור <span className="font-semibold" dir="ltr">{email}</span>, נשלח אליו
            קישור לבחירת סיסמה חדשה. הקישור תקף לשעה.
          </p>
          {/* Worth saying: the same click that resets a password also confirms
              an address that was never confirmed, which is the other reason
              someone finds themselves locked out. */}
          <p className="text-sm text-muted">
            אם ההרשמה מעולם לא אומתה — הקישור הזה גם יאמת אותה.
          </p>
          <Button
            variant="secondary"
            className="self-start"
            onClick={() => { setResetSent(false); setMode("signin"); }}
          >
            חזרה להתחברות
          </Button>
        </Card>
      </EntryFrame>
    );
  }

  if (confirmSent) {
    return (
      <EntryFrame>
        <Card className="flex flex-col gap-3">
          <h1 className="font-display text-2xl font-bold">נשלח אליך אימייל אימות</h1>
          <p className="text-base leading-relaxed text-ink-soft">
            שלחנו קישור ל־<span className="font-semibold" dir="ltr">{email}</span>. לחץ עליו כדי
            להשלים את ההרשמה, ואז חזור לכאן להתחבר.
          </p>
          <Button
            variant="secondary"
            className="self-start"
            onClick={() => { setConfirmSent(false); setMode("signin"); }}
          >
            כבר אימתתי — למסך ההתחברות
          </Button>
        </Card>
      </EntryFrame>
    );
  }

  return (
    <EntryFrame notice={notice}>
      <Card>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <h1 className="font-display text-2xl font-bold">
            {mode === "signup" ? "פתיחת חשבון" : mode === "forgot" ? "איפוס סיסמה" : "התחברות"}
          </h1>

          {mode === "forgot" && (
            <p className="-mt-2 text-base leading-relaxed text-ink-soft">
              הקלד את כתובת האימייל שלך ונשלח אליה קישור לבחירת סיסמה חדשה.
            </p>
          )}

          {mode === "signup" && (
            <Field
              label="שם מלא"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              autoComplete="name"
              required
            />
          )}

          <Field
            label="אימייל"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            dir="ltr"
            required
          />

          {mode !== "forgot" && (
            <Field
              label="סיסמה"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              hint={mode === "signup" ? "לפחות 6 תווים" : undefined}
              required
            />
          )}

          {error && <ErrorNote>{error}</ErrorNote>}

          <Button type="submit" disabled={busy} className="mt-1">
            {busy
              ? "רגע..."
              : mode === "signup"
                ? "פתח חשבון"
                : mode === "forgot"
                  ? "שלח קישור"
                  : "התחבר"}
          </Button>

          {/* On the sign-in screen, where somebody has just failed to get in
              — not buried in a menu they would have to go looking for. */}
          {mode === "signin" && (
            <button
              type="button"
              onClick={() => { setMode("forgot"); setError(null); }}
              className="self-start text-sm text-ink-soft underline underline-offset-2 hover:text-ink"
            >
              שכחת סיסמה?
            </button>
          )}

          {mode === "forgot" && (
            <button
              type="button"
              onClick={() => { setMode("signin"); setError(null); }}
              className="self-start text-sm text-ink-soft underline underline-offset-2 hover:text-ink"
            >
              חזרה להתחברות
            </button>
          )}
        </form>
      </Card>

      {mode !== "forgot" && (
        <p className="text-base text-ink-soft">
          {mode === "signup" ? "כבר יש לך חשבון?" : "אין לך עדיין חשבון?"}{" "}
          <button
            type="button"
            className="font-semibold text-brand underline underline-offset-2"
            onClick={() => { setMode(mode === "signup" ? "signin" : "signup"); setError(null); }}
          >
            {mode === "signup" ? "התחבר" : "פתח חשבון"}
          </button>
        </p>
      )}
    </EntryFrame>
  );
}
