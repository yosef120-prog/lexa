import { useState, type FormEvent } from "react";
import { supabase } from "@/lib/supabase";
import { seedStarterForms } from "@/lib/intake";
import { useAuth } from "@/lib/auth";
import { EntryFrame } from "@/components/entry-frame";
import { Button, Card, ErrorNote, Field } from "@/components/ui";

/**
 * Shown once, to a signed-in user who belongs to no firm yet.
 *
 * The firm and its owner are created by one database function rather than two
 * calls from here: a failure between them would leave a firm that RLS hides
 * from everyone, its creator included.
 */
export function CreateFirmScreen() {
  const { refreshMembership, signOut } = useAuth();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<"idle" | "firm" | "forms">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStage("firm");
    setError(null);

    const { data, error } = await supabase.rpc("create_organization", { org_name: name });

    if (error) {
      setError(
        error.message.includes("ORG_NAME_REQUIRED")
          ? "צריך שם למשרד."
          : `לא הצלחנו ליצור את המשרד: ${error.message}`,
      );
      setBusy(false);
      setStage("idle");
      return;
    }

    // The firm exists from here on, so nothing below may keep the owner out of
    // it. The questionnaires are a head start, not a condition: whatever
    // happens to them, the next line lets him in, and the builder's template
    // buttons put back anything that did not make it.
    setStage("forms");
    await seedStarterForms(data as string);

    await refreshMembership();
  }

  return (
    <EntryFrame>
      <Card>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <h1 className="font-display text-2xl font-bold">כמעט שם</h1>
            <p className="text-base leading-relaxed text-ink-soft">
              נותר להקים את המשרד. אתה תהיה הבעלים שלו.
            </p>
          </div>

          <Field
            label="שם המשרד"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="לדוגמה: דניאל שמעונוב, עורך דין"
            hint="אפשר לשנות בהמשך."
            autoFocus
            required
          />
          {error && <ErrorNote>{error}</ErrorNote>}
          <Button type="submit" disabled={busy} className="mt-1">
            {stage === "forms" ? "מכין את השאלונים..." : busy ? "מקים..." : "הקם משרד"}
          </Button>
        </form>
      </Card>

      <button
        type="button"
        onClick={signOut}
        className="self-start text-sm text-ink-soft underline underline-offset-2 hover:text-ink"
      >
        התנתק
      </button>
    </EntryFrame>
  );
}
