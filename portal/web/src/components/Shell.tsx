import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { api, BASE } from "../lib";
import { useToast } from "../toast";

interface Auth { user: string }
const AuthContext = createContext<Auth>({ user: "" });

const ICONS = {
  jobs: "M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z",
  insp: "M9 12l2 2 4-4M7 3h10a2 2 0 012 2v14a2 2 0 01-2 2H7a2 2 0 01-2-2V5a2 2 0 012-2z",
  leads: "M3 5h18l-7 8v6l-4 2v-8z",
  acc: "M3 20h18M5 20V10M9.5 20V10M14.5 20V10M19 20V10M12 3l9 5H3z",
  quotes: "M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9zM14 3v6h6M9 13h6M9 17h4",
  people: "M9 11a4 4 0 100-8 4 4 0 000 8zM2 21a7 7 0 0114 0M16 4a3.5 3.5 0 010 7M18 14a6 6 0 014 7",
  company: "M4 21V4a1 1 0 011-1h9a1 1 0 011 1v17M15 9h4a1 1 0 011 1v11M2 21h20M8 7h3M8 11h3M8 15h3",
  web: "M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z",
  out: "M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9",
  plus: "M12 5v14M5 12h14",
  search: "M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-4.3-4.3",
} as const;
export type IconName = keyof typeof ICONS;
export const Icon = ({ name }: { name: IconName }) => (
  <svg viewBox="0 0 24 24" className="ico" aria-hidden="true"><path d={ICONS[name]} /></svg>
);

function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden="true">
      <rect x="3" y="2" width="27" height="33" rx="4.5" fill="#fff" />
      <rect x="8" y="8" width="17" height="3.2" rx="1.6" fill="#0B1B3A" />
      <rect x="8" y="14.5" width="12" height="3.2" rx="1.6" fill="#0B1B3A" />
      <rect x="8" y="21" width="8" height="3.2" rx="1.6" fill="#0B1B3A" />
      <circle cx="29" cy="29" r="9.5" fill="#FF6A1A" stroke="#0B1B3A" strokeWidth="3.2" />
      <path d="M24.3 29.4l3.3 3.3 6.1-6.7" fill="none" stroke="#fff" strokeWidth="2.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
export { LogoMark };

// Installing as a phone app. Android and desktop Chrome offer a real install button; iPhones only have the Share menu.
let installPrompt: { prompt: () => void; userChoice: Promise<unknown> } | null = null;
navigator.serviceWorker?.register(BASE + "/sw.js").catch(() => {});
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e as unknown as typeof installPrompt; });
async function addToPhone() {
  if (installPrompt) { installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; return; }
  alert(/iPhone|iPad|iPod/.test(navigator.userAgent) ? "On your iPhone: open this page in Safari, tap the Share button, then “Add to Home Screen”."
    : "Open your browser's menu (⋮), then choose “Add to Home screen” or “Install app”.");
}

/** Signed-in area: asks the server who you are, and sends you to /login if nobody. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<string | null>(null);
  useEffect(() => {
    api<{ authenticated: boolean; username: string }>("GET", "/api/me")
      .then((me) => (me.authenticated ? setUser(me.username) : location.replace(BASE + "/login")))
      .catch(() => { /* api() already redirected on 401 */ });
  }, []);
  if (user === null) return null;
  return <AuthContext.Provider value={{ user }}>{children}</AuthContext.Provider>;
}

const NAV: [IconName, string, string][] = [["jobs", "Jobs", "/"], ["insp", "Inspections", "/inspections"], ["people", "Contractors", "/contractors"], ["leads", "Leads", "/leads"], ["quotes", "Quotes", "/quotes"], ["acc", "Accounting", "/accounting"], ["company", "Company", "/company"]];

/** Page frame: sidebar, title bar, then the page's own <main>. */
export function Shell({ title, sub, actions, tabs, banner, children }: { title: string; sub?: string; actions?: ReactNode; tabs?: ReactNode; banner?: ReactNode; children: ReactNode }) {
  const { user } = useContext(AuthContext);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const { guard } = useToast();
  const logout = guard(async () => {
    await api("POST", "/api/logout");
    navigate("/login", { replace: true });
  });
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <div className="app">
        <aside className={menu ? "side open" : "side"}>
          <Link className="logo" to="/" aria-label="Job board">
            <LogoMark className="mark" />
            <span><b>Property Inspections</b><small>UK · admin</small></span>
          </Link>
          <button type="button" className="burger" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>☰</button>
          <nav aria-label="Main" className="sidenav">
            {NAV.map(([icon, label, to]) => (
              <Link key={to} to={to} onClick={() => setMenu(false)} aria-current={pathname === to ? "page" : undefined}>
                <Icon name={icon} /><span>{label}</span>
              </Link>
            ))}
          </nav>
          <div className="side-foot">
            {BASE && <a href="/" className="navlink"><Icon name="web" /><span>Website</span></a>}
            {user && <div className="who"><i aria-hidden="true">{user.slice(0, 1).toUpperCase()}</i><span>{user}</span></div>}
            <button className="navlink phone-only" type="button" onClick={addToPhone}><Icon name="plus" /><span>Add to your phone</span></button>
            <button className="navlink" type="button" onClick={logout}><Icon name="out" /><span>Sign out</span></button>
          </div>
        </aside>
        <div className="content">
          {banner}
          <header className="top">
            <div className="titles"><h1>{title}</h1>{sub && <p>{sub}</p>}</div>
            <div className="top-actions">{actions}</div>
          </header>
          {tabs}
          {children}
        </div>
      </div>
    </>
  );
}
