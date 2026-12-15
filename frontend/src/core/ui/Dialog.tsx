import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

/**
 * A side drawer: a panel that slides in from the right over a dimmed page. The whole site uses this instead of centred pop-ups.
 * Built on the native <dialog> element, so focus is trapped and Esc closes it without any extra code. The header stays put while
 * the body scrolls, and on a phone the drawer fills the screen. `size="sm"` is the compact form for quick questions: a small card
 * pinned to the top right, only as tall as its content.
 */
export function Dialog({ open, onClose, title, description, children, size = "md" }: { open: boolean; onClose: () => void; title: string; description?: string; children: ReactNode; size?: "sm" | "md" | "lg" }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // React's `autoFocus` runs before the drawer is open, so a field that should take focus is marked instead.
      dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className={
        size === "sm"
          ? "drawer bottom-auto m-0 mt-4 mr-4 ml-auto h-fit max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-sm flex-col overflow-hidden rounded-2xl border border-line bg-white p-0 shadow-2xl backdrop:bg-plum-950/30 open:flex"
          : `drawer m-0 ml-auto h-dvh max-h-dvh w-full ${size === "lg" ? "max-w-2xl" : "max-w-lg"} flex-col overflow-hidden rounded-none border-l border-line bg-white p-0 shadow-2xl backdrop:bg-plum-950/40 open:flex`
      }
    >
      <div className="flex shrink-0 items-start justify-between gap-4 border-b border-line px-6 py-4">
        <div>
          <h2 className={size === "sm" ? "text-base font-semibold text-ink-900" : "text-lg font-semibold text-ink-900"}>{title}</h2>
          {description && <p className="mt-0.5 text-sm text-ink-500">{description}</p>}
        </div>
        <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-ink-500 hover:bg-surface" aria-label="Close">
          <X className="h-5 w-5" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{open && children}</div>
    </dialog>
  );
}
