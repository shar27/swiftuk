import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { errMsg } from "./lib";

type Toast = { msg: string; bad: boolean } | null;
interface Ctx { toast: (msg: string, bad?: boolean) => void; guard: <A extends unknown[]>(fn: (...a: A) => Promise<unknown> | unknown) => (...a: A) => Promise<void> }
const ToastContext = createContext<Ctx>(null!);
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<Toast>(null);
  const timer = useRef<number>(undefined);
  const toast = useCallback((msg: string, bad = false) => {
    clearTimeout(timer.current);
    setT({ msg, bad });
    // Errors stay until dismissed (WCAG 2.2.1); routine confirmations clear themselves.
    if (!bad) timer.current = window.setTimeout(() => setT(null), 4000);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  /** Wrap an async handler so a failure shows as an error toast instead of an unhandled rejection. */
  const guard = useCallback<Ctx["guard"]>((fn) => async (...a) => {
    try { await fn(...a); } catch (e) { toast(errMsg(e), true); }
  }, [toast]);
  return (
    <ToastContext.Provider value={{ toast, guard }}>
      {children}
      <div id="toast" role="status" aria-live="polite" className={t ? "show" + (t.bad ? " bad" : "") : ""}>
        {t && <span>{t.msg}</span>}
        {t?.bad && <button type="button" onClick={() => setT(null)}>Dismiss</button>}
      </div>
    </ToastContext.Provider>
  );
}
