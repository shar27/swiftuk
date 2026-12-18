const BASE = document.querySelector('meta[name="base"]')?.content || "";
const $ = (id) => document.getElementById(id);
let challenge = "", cooldownTimer;

async function post(url, body) {
  const r = await fetch(BASE + url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `Error ${r.status}`), { restart: !!data.restart });
  return data;
}
function busy(btn, on, label) { btn.disabled = on; if (label) btn.textContent = on ? "Please wait…" : label; }
function show(step) { $("setup").classList.add("hidden"); $("step1").classList.toggle("hidden", step !== 1); $("step2").classList.toggle("hidden", step !== 2); (step === 1 ? $("username") : $("code")).focus(); }

function startCooldown(sec = 30) {
  const b = $("resend"); clearInterval(cooldownTimer); let left = sec; b.disabled = true;
  const tick = () => { b.textContent = left > 0 ? `Resend code (${left}s)` : "Resend code"; if (left-- <= 0) { clearInterval(cooldownTimer); b.disabled = false; } };
  tick(); cooldownTimer = setInterval(tick, 1000);
}
function restart(msg) { challenge = ""; $("code").value = ""; $("err2").textContent = ""; $("err1").textContent = msg || ""; $("password").value = ""; show(1); }

$("toggle").addEventListener("click", () => {
  const p = $("password"), on = p.type === "password";
  p.type = on ? "text" : "password"; $("toggle").textContent = on ? "Hide" : "Show";
  $("toggle").setAttribute("aria-label", on ? "Hide password" : "Show password"); // name matches the visible text; no extra aria-pressed
});

$("step1").addEventListener("submit", async (e) => {
  e.preventDefault(); $("err1").textContent = ""; $("username").removeAttribute("aria-invalid"); $("password").removeAttribute("aria-invalid");
  if (!$("username").value.trim() || !$("password").value) { $("err1").textContent = "Enter your username and password."; return; }
  busy($("go1"), true, "Continue");
  try {
    const r = await post("/api/login", { username: $("username").value, password: $("password").value });
    challenge = r.challenge; $("hint").textContent = r.emailHint; $("password").value = "";
    show(2); startCooldown();
  } catch (x) { $("err1").textContent = x.message; $("username").setAttribute("aria-invalid", "true"); $("password").setAttribute("aria-invalid", "true"); $("password").select(); }
  finally { busy($("go1"), false, "Continue"); }
});

$("step2").addEventListener("submit", async (e) => {
  e.preventDefault(); $("err2").textContent = ""; $("err2").classList.remove("ok");
  const code = $("code").value.replace(/\D/g, "");
  if (code.length !== 6) { $("err2").textContent = "Enter the 6-digit code from your email."; return; }
  busy($("go2"), true, "Sign in");
  try { await post("/api/login/verify", { challenge, code }); location.replace(BASE + "/"); }
  catch (x) { if (x.restart) return restart(x.message); $("err2").textContent = x.message; $("code").select(); busy($("go2"), false, "Sign in"); }
});

$("setup").addEventListener("submit", async (e) => {
  e.preventDefault(); $("err0").textContent = "";
  const v = { username: $("s-user").value, email: $("s-email").value, password: $("s-pw").value, confirm: $("s-pw2").value };
  if (!v.username.trim() || !v.email.trim() || !v.password) { $("err0").textContent = "Fill in every field."; return; }
  busy($("go0"), true, "Create account");
  try { await post("/api/setup", v); location.replace(BASE + "/"); }
  catch (x) { $("err0").textContent = x.message; busy($("go0"), false, "Create account"); if (/already complete/.test(x.message)) setTimeout(() => location.reload(), 1500); }
});

// Decide which form to open with: first-run setup, or the normal sign-in.
(async () => {
  let needed = false;
  try { needed = (await (await fetch(BASE + "/api/setup")).json()).needed; } catch { /* fall back to sign-in */ }
  $("setup").classList.toggle("hidden", !needed); $("step1").classList.toggle("hidden", needed);
  (needed ? $("s-user") : $("username")).focus();
})();

$("resend").addEventListener("click", async () => {
  $("err2").textContent = ""; $("err2").classList.remove("ok");
  try { await post("/api/login/resend", { challenge }); $("err2").textContent = "A new code is on its way."; $("err2").classList.add("ok"); startCooldown(); $("code").focus(); }
  catch (x) { if (x.restart) return restart(x.message); $("err2").textContent = x.message; }
});
$("back").addEventListener("click", () => restart(""));
