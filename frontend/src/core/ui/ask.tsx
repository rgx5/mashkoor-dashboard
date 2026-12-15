import { useEffect, useState } from "react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

/**
 * Quick questions, asked in a side drawer instead of the browser's pop-up boxes: "are you sure?", "why?" and "copy this link".
 * Call them from anywhere, like the browser's own `confirm` and `prompt`, but await the answer:
 *   if (await confirmAction("Delete this FAQ?")) …
 *   const reason = await askText({ title: "Reject payment", label: "Why is it being rejected?" });  // null if dismissed
 * `<AskHost />` is mounted once at the root and shows whichever question is waiting.
 */
type Request =
  | { kind: "confirm"; title: string; message: string; confirmLabel: string; danger: boolean; done: (ok: boolean) => void }
  | { kind: "text"; title: string; label: string; confirmLabel: string; initial: string; done: (value: string | null) => void }
  | { kind: "copy"; title: string; value: string; done: () => void };

let show: ((request: Request) => void) | null = null;

export interface ConfirmOptions {
  title?: string;
  confirmLabel?: string;
  /** Style the button as a destructive action. On by default: nearly every confirmation here is a delete or a cancel. */
  danger?: boolean;
}

/** Resolves true if the person confirms, false if they dismiss the drawer. */
export function confirmAction(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  return new Promise((resolve) => {
    if (!show) return resolve(false); // no host mounted: never carry on with something destructive unasked
    show({ kind: "confirm", title: options.title ?? "Are you sure?", message, confirmLabel: options.confirmLabel ?? "Yes, continue", danger: options.danger ?? true, done: resolve });
  });
}

/** Resolves the trimmed text (never empty), or null if dismissed. */
export function askText(options: { title: string; label: string; confirmLabel?: string; initial?: string }): Promise<string | null> {
  return new Promise((resolve) => {
    if (!show) return resolve(null);
    show({ kind: "text", title: options.title, label: options.label, confirmLabel: options.confirmLabel ?? "Continue", initial: options.initial ?? "", done: resolve });
  });
}

/** Shows a link the person can copy, when the browser wouldn't let us copy it for them. */
export function showCopyValue(title: string, value: string): Promise<void> {
  return new Promise((resolve) => {
    if (!show) return resolve();
    show({ kind: "copy", title, value, done: resolve });
  });
}

export function AskHost() {
  const [queue, setQueue] = useState<Request[]>([]);
  const [text, setText] = useState("");
  const current = queue[0];

  useEffect(() => {
    show = (request) => setQueue((q) => [...q, request]);
    return () => {
      show = null;
    };
  }, []);

  useEffect(() => {
    if (current?.kind === "text") setText(current.initial);
  }, [current]);

  const finish = (answer: "yes" | "no") => {
    if (!current) return;
    if (current.kind === "confirm") current.done(answer === "yes");
    else if (current.kind === "text") current.done(answer === "yes" && text.trim() ? text.trim() : null);
    else current.done();
    setQueue((q) => q.slice(1));
  };

  return (
    <Dialog open={Boolean(current)} onClose={() => finish("no")} title={current?.title ?? ""} size="sm">
      {current?.kind === "confirm" && (
        <div className="space-y-5">
          <p className="text-sm text-ink-700">{current.message}</p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => finish("no")} data-autofocus>
              Cancel
            </Button>
            <Button variant={current.danger ? "danger" : "primary"} onClick={() => finish("yes")}>
              {current.confirmLabel}
            </Button>
          </div>
        </div>
      )}
      {current?.kind === "text" && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) finish("yes");
          }}
        >
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{current.label}</span>
            <textarea data-autofocus rows={4} className="w-full rounded-lg border border-line px-3 py-2 text-sm" value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => finish("no")}>
              Cancel
            </Button>
            <Button type="submit" disabled={!text.trim()}>
              {current.confirmLabel}
            </Button>
          </div>
        </form>
      )}
      {current?.kind === "copy" && (
        <div className="space-y-4">
          <input readOnly data-autofocus value={current.value} onFocus={(e) => e.currentTarget.select()} className="w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-xs" aria-label={current.title} />
          <div className="flex justify-end">
            <Button onClick={() => finish("yes")}>Done</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
