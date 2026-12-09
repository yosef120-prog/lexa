import type { Snapshot } from "@/lib/dashboard";
import { Dashboard } from "@/components/dashboard";

export function TeamScreen({
  go,
  snap,
}: {
  snap: Snapshot | null;
  go: {
    matters: () => void;
    tasks: () => void;
    diary: () => void;
    clients: () => void;
    intakes: () => void;
    client: (id: string) => void;
  };
}) {
  return (
    <div className="mx-auto w-full max-w-3xl 2xl:max-w-5xl p-4 sm:p-6">
      <Dashboard go={go} snap={snap} />
    </div>
  );
}
