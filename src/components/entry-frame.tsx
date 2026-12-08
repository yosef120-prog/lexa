import type { ReactNode } from "react";

/**
 * The frame around every screen a person sees before they are inside the app:
 * signing in, opening an account, choosing a new password, the second step,
 * naming a new firm, accepting an invitation.
 *
 * One component, because these six were six different screens with three
 * different LEXA marks on them, and the first impression a law firm gets of
 * this product was that nobody had looked at it twice.
 *
 * Two columns on a wide screen: the form where the eye starts, which in Hebrew
 * is the right, and a quiet panel on the left saying what this is. On a phone
 * the panel becomes a line above the card, because a phone screen belongs to
 * the form and nothing else.
 *
 * Nothing in the panel is a claim. Every line names something the product
 * actually does.
 */
export function EntryFrame({
  children,
  notice,
}: {
  children: ReactNode;
  /** Shown above the card — an invitation that explains why this screen is here. */
  notice?: ReactNode;
}) {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[minmax(0,34rem)_1fr]">
      <div className="flex min-h-dvh flex-col justify-center px-5 py-10 sm:px-10 lg:min-h-full">
        <div className="mx-auto flex w-full max-w-md flex-col gap-6">
          <Wordmark />
          {notice}
          {children}
        </div>
      </div>

      <SidePanel />
    </div>
  );
}

/** The name, set once, in the serif that makes this read as a law office. */
function Wordmark() {
  return (
    <div className="flex items-baseline gap-2.5 lg:hidden">
      <span className="font-display text-2xl font-bold tracking-[0.14em] text-ink">LEXA</span>
      <span className="h-1.5 w-1.5 rounded-full bg-brand" aria-hidden="true" />
      <span className="text-sm text-muted">ניהול משרד עורכי דין</span>
    </div>
  );
}

function SidePanel() {
  return (
    <div className="hidden bg-sidebar lg:flex lg:flex-col lg:justify-center lg:px-14 lg:py-16">
      <div className="flex max-w-md flex-col gap-10">
        <div className="flex flex-col gap-3">
          <div className="flex items-baseline gap-3">
            <span className="font-display text-4xl font-bold tracking-[0.16em] text-white">
              LEXA
            </span>
            <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
          </div>
          <p className="text-base text-sidebar-soft">ניהול משרד עורכי דין</p>
        </div>

        <div className="h-px w-16 bg-sidebar-line" aria-hidden="true" />

        <h2 className="font-display text-2xl leading-relaxed text-balance text-white">
          הלקוחות, התיקים והמסמכים החתומים — במקום אחד, בעברית.
        </h2>

        <ul className="flex flex-col gap-5">
          <Line icon={<LinkIcon />}>
            שאלון שנשלח בקישור אחד. התשובות והמסמכים נוחתים ישר בכרטיס הלקוח.
          </Line>
          <Line icon={<PenIcon />}>
            ייפוי כוח והצהרות נחתמים מהטלפון, עם רישום של מתי ומהיכן נחתמו.
          </Line>
          <Line icon={<FolderIcon />}>
            תיקים, יומן, משימות, חיובים ותשלומים — בלי לעבור בין שלוש תוכנות.
          </Line>
        </ul>
      </div>
    </div>
  );
}

function Line({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex gap-3.5">
      <span className="mt-0.5 shrink-0 text-accent" aria-hidden="true">
        {icon}
      </span>
      <span className="text-base leading-relaxed text-sidebar-soft">{children}</span>
    </li>
  );
}

/* Line icons, drawn here rather than pulled in: three shapes do not justify a
   dependency, and these inherit the colour of the text beside them. */

const stroke = {
  width: 20,
  height: 20,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

function LinkIcon() {
  return (
    <svg {...stroke}>
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </svg>
  );
}

function PenIcon() {
  return (
    <svg {...stroke}>
      <path d="M3 20h18" />
      <path d="M5.5 16.5 16 6a2.1 2.1 0 0 1 3 3L8.5 19.5 4 21z" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg {...stroke}>
      <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2.5h7A1.5 1.5 0 0 1 19 10v7.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 3 17.5z" />
    </svg>
  );
}
