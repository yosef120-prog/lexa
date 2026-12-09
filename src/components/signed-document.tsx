import { useEffect, useState } from "react";
import { signatureUrl } from "@/lib/intake";
import { Button, Card, ErrorNote } from "@/components/ui";

/**
 * Reading the document a client actually signed.
 *
 * The firm writes its power of attorney once, with brackets in it, and every
 * client signs a different filled-in copy of it — their name, their identity
 * number, their parcel. That copy is what was agreed to, and it was being kept
 * and never shown: the card said "אושר" and the wording sat in the database
 * where nobody at the firm could reach it. A signed document you cannot read
 * is not a signed document.
 *
 * Printing goes to a page of its own rather than to this one. The dialog is a
 * fixed box with a scrollbar, and printing it put one screenful of a long
 * document on paper, in a dark frame.
 */
export function SignedDocument({
  title,
  text,
  formName,
  clientName,
  firmName,
  signedAt,
  signedIp,
  signature,
  onClose,
}: {
  title: string;
  text: string;
  formName: string | null;
  clientName: string;
  firmName: string;
  signedAt: string | null;
  signedIp: string | null;
  /** The graphic signature from the same questionnaire, when it asked for one. */
  signature: { path: string; filename: string } | null;
  onClose: () => void;
}) {
  const [signatureSrc, setSignatureSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Closing with the keyboard, because this opens over whatever somebody was
  // reading and the way out of a document is Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (!signature) return;
    let live = true;
    signatureUrl(signature.path)
      .then((url) => live && setSignatureSrc(url))
      // The wording is the document. A signature image that will not load is
      // worth saying and not worth hiding the text over.
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [signature]);

  const when = signedAt ? new Date(signedAt).toLocaleDateString("he-IL") : null;
  const line = [clientName, when && `אישר ב־${when}`, formName && `מתוך ${formName}`]
    .filter(Boolean)
    .join(" · ");

  // What makes an electronic signature worth anything later: when, and from
  // where. The database has recorded both since the signature pad was built;
  // this is the first screen to say so.
  const record = signedAt
    ? [
        `נחתם דיגיטלית ב־${new Date(signedAt).toLocaleString("he-IL")}`,
        signedIp && `מכתובת ${signedIp}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink/40 p-4 sm:items-center"
      onClick={onClose}
    >
      {/* The backdrop closes; the document does not close when read. */}
      <Card className="my-auto w-full max-w-2xl">
        <div onClick={(e) => e.stopPropagation()} className="flex flex-col gap-4">
          <div className="border-b border-rule/70 pb-3">
            <p className="text-xs font-semibold tracking-wide text-muted">{firmName}</p>
            <h2 className="font-display text-xl font-semibold">{title}</h2>
            {line && <p className="mt-0.5 text-sm text-muted">{line}</p>}
          </div>

          {error && <ErrorNote>{error}</ErrorNote>}

          {/* The wording as agreed, not reflowed. A bracket still in it is a
              field nobody could fill, and it is meant to be visible. */}
          <div className="max-h-[60vh] overflow-y-auto rounded-md bg-ground p-4">
            <p className="whitespace-pre-wrap text-[0.9375rem] leading-relaxed">{text}</p>
          </div>

          {signature && (
            <div className="border-t border-rule pt-3">
              <p className="mb-1.5 text-xs text-muted">החתימה שנמסרה עם השאלון:</p>
              {signatureSrc ? (
                <img
                  src={signatureSrc}
                  alt={`חתימת ${clientName}`}
                  className="max-h-24 rounded border border-rule bg-white p-1"
                />
              ) : (
                !error && <p className="text-xs text-muted">טוען חתימה...</p>
              )}
              {record && <p className="mt-1.5 text-xs text-muted">{record}</p>}
            </div>
          )}

          <div className="flex flex-wrap gap-2 border-t border-rule pt-3">
            <Button
              variant="secondary"
              onClick={() =>
                printDocument({ title, text, line, firmName, signatureSrc, record })
              }
            >
              הדפס או שמור כ-PDF
            </Button>
            <Button variant="ghost" onClick={onClose}>
              סגור
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}

/**
 * The document on a page of its own, in a frame nobody sees.
 *
 * Built node by node with textContent rather than as a string of HTML: this
 * wording came out of a form open to anybody holding a link, and it opens
 * inside the firm's own session.
 */
function printDocument({
  title,
  text,
  line,
  firmName,
  signatureSrc,
  record,
}: {
  title: string;
  text: string;
  line: string;
  firmName: string;
  signatureSrc: string | null;
  record: string | null;
}) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("title", "הדפסה");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);

  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) {
    frame.remove();
    return;
  }

  doc.open();
  doc.write('<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8"></head><body></body></html>');
  doc.close();
  doc.title = title;

  const style = doc.createElement("style");
  style.textContent = `
    @page { margin: 20mm; }
    body { margin: 0; color: #111827; font-family: David, "Frank Ruhl Libre", "Times New Roman", serif; }
    .firm { margin: 0; font-size: 10pt; letter-spacing: .04em; color: #4b5563; }
    h1 { margin: 2pt 0 2pt; font-size: 17pt; }
    .meta { margin: 0 0 14pt; padding-bottom: 8pt; border-bottom: 1px solid #d1d5db; font-size: 10pt; color: #4b5563; }
    .body { margin: 0; font-size: 12pt; line-height: 1.75; white-space: pre-wrap; }
    .sign { margin-top: 18pt; padding-top: 10pt; border-top: 1px solid #d1d5db; font-size: 10pt; color: #374151; }
    .sign img { display: block; margin-top: 6pt; max-width: 70mm; max-height: 30mm; }
    .record { margin: 8pt 0 0; font-size: 9pt; color: #6b7280; }
  `;
  doc.head.appendChild(style);

  const add = (tag: string, className: string, content: string) => {
    const el = doc.createElement(tag);
    el.className = className;
    el.textContent = content;
    doc.body.appendChild(el);
    return el;
  };

  add("p", "firm", firmName);
  add("h1", "", title);
  if (line) add("p", "meta", line);
  add("p", "body", text);

  const done = () => {
    if (record) add("p", "record", record);
    win.focus();
    win.print();
  };

  if (signatureSrc) {
    const box = add("div", "sign", "החתימה שנמסרה עם השאלון:");
    const img = doc.createElement("img");
    img.alt = "חתימה";
    // Printed only once the image is on the page: printing before it loads
    // puts out the document with an empty square where the signature is.
    img.onload = done;
    img.onerror = done;
    img.src = signatureSrc;
    box.appendChild(img);
  } else {
    done();
  }

  // Taken away when the dialog closes, and after long enough that a slow
  // decision does not lose the frame mid-print.
  win.addEventListener("afterprint", () => frame.remove());
  setTimeout(() => frame.remove(), 120_000);
}
