import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

/** A modal <dialog>. Mount it to open it; it puts focus back where it was when it closes. */
export function Dialog({ label, labelledBy, wide, className, onClose, children }: { label?: string; labelledBy?: string; wide?: boolean; className?: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => {
      d.close();
      opener?.focus?.();
    };
  }, []);
  return (
    <dialog ref={ref} className={[wide ? "wide" : "", className].filter(Boolean).join(" ") || undefined} aria-label={label} aria-labelledby={labelledBy} onClose={onClose}>
      {children}
    </dialog>
  );
}

/** Title bar + body + optional footer, the frame every dialog shares. */
export function DlgFrame({ title, onClose, footer, children, as: Tag = "div", onSubmit }: { title: string; onClose: () => void; footer?: ReactNode; children: ReactNode; as?: "div" | "form"; onSubmit?: (e: React.FormEvent) => void }) {
  return (
    <Tag className="dlg" onSubmit={onSubmit as never}>
      <header>
        <h2 id="dlg-title">{title}</h2>
        <button type="button" className="btn" onClick={onClose}>Close</button>
      </header>
      <div className="body">{children}</div>
      {footer && <footer>{footer}</footer>}
    </Tag>
  );
}

interface ConfirmOptions { title: string; message: string; action: string; danger?: boolean }
const ConfirmContext = createContext<(o: ConfirmOptions) => Promise<boolean>>(null!);
export const useConfirm = () => useContext(ConfirmContext);

/** Names the action and the object, says what is lost, verb-first buttons (no "Are you sure?"). */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<{ o: ConfirmOptions; resolve: (v: boolean) => void } | null>(null);
  const confirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => setPending({ o, resolve })), []);
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && (
        <Dialog className="confirm" labelledBy="cf-t" onClose={() => { pending.resolve(false); setPending(null); }}>
          <form
            method="dialog"
            className="dlg"
            onSubmit={(e) => {
              const v = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
              pending.resolve(v?.value === "yes");
              setPending(null);
            }}
          >
            <header><h2 id="cf-t">{pending.o.title}</h2></header>
            <div className="body"><p>{pending.o.message}</p></div>
            <footer>
              <button className="btn" value="no" autoFocus>Cancel</button>
              <button className={"btn " + (pending.o.danger === false ? "primary" : "danger solid")} value="yes">{pending.o.action}</button>
            </footer>
          </form>
        </Dialog>
      )}
    </ConfirmContext.Provider>
  );
}

export const Field = ({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) => (
  <div className="fld">
    <label htmlFor={id}>{label}</label>
    {children}
    {hint && <small className="hint">{hint}</small>}
  </div>
);
