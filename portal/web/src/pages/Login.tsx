import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, BASE, errMsg } from "../lib";
import { LogoMark } from "../components/Shell";

async function post(url: string, body: unknown) {
  const r = await fetch(BASE + url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(data.error || `Error ${r.status}`, r.status, !!data.restart);
  return data as Record<string, any>;
}

type Step = "loading" | "setup" | "signin" | "code";

export default function LoginPage() {
  const [step, setStep] = useState<Step>("loading");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState(false); // the error line also shows "a new code is on its way"
  // sign in
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  // code
  const [challenge, setChallenge] = useState("");
  const [hint, setHint] = useState("");
  const [code, setCode] = useState("");
  const [cooldown, setCooldown] = useState(0);
  // first-run setup
  const [setup, setSetup] = useState({ username: "", email: "", password: "", confirm: "" });
  const firstField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = "Sign in · Property Inspections UK admin";
    document.body.className = "signin";
    return () => { document.body.className = ""; };
  }, []);

  // Decide which form to open with: first-run setup, or the normal sign-in.
  useEffect(() => {
    fetch(BASE + "/api/setup").then((r) => r.json()).then((d) => setStep(d.needed ? "setup" : "signin")).catch(() => setStep("signin"));
  }, []);
  useEffect(() => { if (step === "setup" || step === "signin") firstField.current?.focus(); if (step === "code") codeField.current?.focus(); }, [step]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const fail = (msg: string) => { setError(msg); setInfo(false); };
  const restart = (msg: string) => { setChallenge(""); setCode(""); setPassword(""); setError(msg); setInfo(false); setStep("signin"); };

  async function onSignIn(e: FormEvent) {
    e.preventDefault(); setError("");
    if (!username.trim() || !password) return fail("Enter your username and password.");
    setBusy(true);
    try {
      const r = await post("/api/login", { username, password });
      setChallenge(r.challenge); setHint(r.emailHint); setPassword(""); setStep("code"); setCooldown(30);
    } catch (x) { fail(errMsg(x)); } finally { setBusy(false); }
  }
  async function onCode(e: FormEvent) {
    e.preventDefault(); setError(""); setInfo(false);
    const digits = code.replace(/\D/g, "");
    if (digits.length !== 6) return fail("Enter the 6-digit code from your email.");
    setBusy(true);
    try { await post("/api/login/verify", { challenge, code: digits }); location.replace(BASE + "/"); }
    catch (x) { if (x instanceof ApiError && x.restart) return restart(x.message); fail(errMsg(x)); setBusy(false); }
  }
  async function onSetup(e: FormEvent) {
    e.preventDefault(); setError("");
    if (!setup.username.trim() || !setup.email.trim() || !setup.password) return fail("Fill in every field.");
    setBusy(true);
    try { await post("/api/setup", setup); location.replace(BASE + "/"); }
    catch (x) { const m = errMsg(x); fail(m); setBusy(false); if (/already complete/.test(m)) setTimeout(() => location.reload(), 1500); }
  }
  async function resend() {
    setError(""); setInfo(false);
    try { await post("/api/login/resend", { challenge }); setError("A new code is on its way."); setInfo(true); setCooldown(30); codeField.current?.focus(); }
    catch (x) { if (x instanceof ApiError && x.restart) return restart(x.message); fail(errMsg(x)); }
  }

  return (
    <main className="signin-wrap">
      <div className="signin-brand" aria-hidden="true">
        <LogoMark />
        <span>Property Inspections UK<small>Admin</small></span>
      </div>

      {step === "setup" && (
        <form className="login" onSubmit={onSetup} noValidate>
          <h1>Create your account</h1>
          <p>Welcome. Choose how you’ll sign in. This only appears once, and later sign-ins send a code to the email below.</p>
          <label htmlFor="s-user">Username</label>
          <input id="s-user" ref={firstField} value={setup.username} onChange={(e) => setSetup({ ...setup, username: e.target.value })} autoComplete="username" autoCapitalize="none" spellCheck={false} required aria-describedby="err0" />
          <label htmlFor="s-email" className="gap">Email (for sign-in codes)</label>
          <input id="s-email" type="email" value={setup.email} onChange={(e) => setSetup({ ...setup, email: e.target.value })} autoComplete="email" placeholder="name@example.com" required aria-describedby="err0" />
          <label htmlFor="s-pw" className="gap">Password (at least 10 characters)</label>
          <input id="s-pw" type="password" value={setup.password} onChange={(e) => setSetup({ ...setup, password: e.target.value })} autoComplete="new-password" required aria-describedby="err0" />
          <label htmlFor="s-pw2" className="gap">Confirm password</label>
          <input id="s-pw2" type="password" value={setup.confirm} onChange={(e) => setSetup({ ...setup, confirm: e.target.value })} autoComplete="new-password" required aria-describedby="err0" />
          <p className="err" id="err0" role="alert">{error}</p>
          <button className="btn primary" type="submit" disabled={busy}>{busy ? "Please wait…" : "Create account"}</button>
        </form>
      )}

      {step === "signin" && (
        <form className="login" onSubmit={onSignIn} noValidate>
          <h1>Sign in</h1>
          <p>Enter your username and password. We’ll then email you a code.</p>
          <label htmlFor="username">Username</label>
          <input id="username" ref={firstField} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required aria-describedby="err1" aria-invalid={error ? true : undefined} />
          <label htmlFor="password" className="gap">Password</label>
          <div className="pw">
            <input id="password" type={showPw ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required aria-describedby="err1" aria-invalid={error ? true : undefined} />
            <button type="button" className="show" aria-label={showPw ? "Hide password" : "Show password"} onClick={() => setShowPw((s) => !s)}>{showPw ? "Hide" : "Show"}</button>
          </div>
          <p className="err" id="err1" role="alert">{error}</p>
          <button className="btn primary" type="submit" disabled={busy}>{busy ? "Please wait…" : "Continue"}</button>
        </form>
      )}

      {step === "code" && (
        <form className="login" onSubmit={onCode} noValidate>
          <h1>Check your email</h1>
          <p>We sent a 6-digit code to <strong>{hint}</strong>. It expires in 10 minutes.</p>
          <label htmlFor="code">Sign-in code</label>
          <input id="code" ref={codeField} className="otp" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={7} aria-describedby="err2" required />
          <p className={info ? "err ok" : "err"} id="err2" role="alert">{error}</p>
          <button className="btn primary" type="submit" disabled={busy}>{busy ? "Please wait…" : "Sign in"}</button>
          <div className="alt">
            <button type="button" className="link" disabled={cooldown > 0} onClick={resend}>{cooldown > 0 ? `Resend code (${cooldown}s)` : "Resend code"}</button>
            <button type="button" className="link" onClick={() => restart("")}>Use a different account</button>
          </div>
        </form>
      )}
    </main>
  );
}
