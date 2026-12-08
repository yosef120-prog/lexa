import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import {
  acceptInvitation,
  describeInviteTrouble,
  peekInvitation,
  ROLE_EXPLAINS,
  ROLE_LABEL,
  type InvitePeek,
} from "@/lib/invitations";
import { AuthScreen } from "@/screens/AuthScreen";
import { EntryFrame } from "@/components/entry-frame";
import { Button, Card, ErrorNote } from "@/components/ui";

/**
 * The other end of an invitation link.
 *
 * The preview runs before anyone signs in, so a person can tell whether the
 * link is for them without first creating an account for a firm they may have
 * never heard of. It says the firm and the address and nothing else — enough
 * to recognise, useless to a stranger who found the link.
 */
export function AcceptInviteScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const { session, refreshMembership } = useAuth();
  const [peek, setPeek] = useState<InvitePeek | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    peekInvitation(token)
      .then(setPeek)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [token]);

  async function join() {
    setBusy(true);
    setError(null);
    try {
      await acceptInvitation(token);
      await refreshMembership();
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  if (!peek && !error) {
    return (
      <div className="flex min-h-full items-center justify-center text-base text-muted">
        טוען...
      </div>
    );
  }

  if (peek && !peek.valid) {
    return (
      <EntryFrame>
        <Card className="flex flex-col gap-3">
          <h1 className="font-display text-2xl font-bold">ההזמנה לא בתוקף</h1>
          <p className="text-base leading-relaxed text-ink-soft">
            {describeInviteTrouble(peek.reason)}
          </p>
          <Button variant="secondary" className="self-start" onClick={onDone}>
            המשך לכניסה הרגילה
          </Button>
        </Card>
      </EntryFrame>
    );
  }

  // Signed out: the invitation stands above the form, with the address it is
  // waiting for said out loud, and the form opens on "create an account" —
  // which is what somebody invited to a firm almost always needs.
  if (!session) {
    return (
      <AuthScreen
        initialMode="signup"
        notice={
          <div className="rounded-xl border border-brand/30 bg-brand/5 px-5 py-4">
            <h1 className="font-display text-xl font-bold">הוזמנת ל{peek?.org_name}</h1>
            <p className="mt-1.5 text-base leading-relaxed text-ink-soft">
              כדי להצטרף, פתח חשבון או התחבר עם{" "}
              <span className="font-semibold" dir="ltr">{peek?.email}</span>.
            </p>
          </div>
        }
      />
    );
  }

  const wrongAccount =
    session.user.email?.toLowerCase() !== (peek?.email ?? "").toLowerCase();

  return (
    <EntryFrame>
      <Card className="flex flex-col gap-4">
        <h1 className="font-display text-2xl font-bold">הוזמנת ל{peek?.org_name}</h1>

        {peek?.role && (
          <div className="rounded-md bg-ground px-4 py-3">
            <p className="font-semibold">כ{ROLE_LABEL[peek.role]}</p>
            <p className="mt-0.5 text-base leading-relaxed text-ink-soft">
              {ROLE_EXPLAINS[peek.role]}
            </p>
          </div>
        )}

        {wrongAccount ? (
          <p className="text-base leading-relaxed text-danger">
            אתה מחובר כ־<span dir="ltr">{session.user.email}</span>, וההזמנה נשלחה ל־
            <span dir="ltr">{peek?.email}</span>. התנתק והתחבר עם הכתובת הנכונה.
          </p>
        ) : (
          <Button onClick={join} disabled={busy} className="self-start">
            {busy ? "מצטרף..." : "הצטרף למשרד"}
          </Button>
        )}

        {error && <ErrorNote>{error}</ErrorNote>}

        <button
          type="button"
          onClick={onDone}
          className="self-start text-sm text-ink-soft underline underline-offset-2 hover:text-ink"
        >
          לא עכשיו
        </button>
      </Card>
    </EntryFrame>
  );
}
