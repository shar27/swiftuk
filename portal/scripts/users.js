// Manage portal users:  npm run user -- <add|passwd|list|remove> [args]
import readline from "node:readline";
import { createUser, setPassword, setEmail, listUsers, removeUser } from "../auth.js";

const [cmd, a, b] = process.argv.slice(2);

function askHidden(q) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(s); else if (s === "\r\n" || s === "\n") process.stdout.write(s); };
    rl.question(q, (ans) => { rl.close(); resolve(ans); });
  });
}
async function password(confirm = true) {
  if (process.env.NEW_PASSWORD) return process.env.NEW_PASSWORD; // non-interactive use
  const p = await askHidden("Password (min 10 chars): ");
  if (confirm && (await askHidden("Repeat password: ")) !== p) throw new Error("Passwords did not match");
  return p;
}
const usage = () => { console.log("Usage:\n  npm run user -- add <username> <email>\n  npm run user -- passwd <username>\n  npm run user -- email <username> <new email>\n  npm run user -- list\n  npm run user -- remove <username>"); process.exit(1); };

try {
  if (cmd === "add" && a && b) { await createUser({ username: a, email: b, password: await password() }); console.log(`Created user "${a}". Sign-in codes will be emailed to ${b}.`); }
  else if (cmd === "passwd" && a) { await setPassword(a, await password()); console.log(`Password updated for "${a}". Existing sessions were signed out.`); }
  else if (cmd === "email" && a && b) { setEmail(a, b); console.log(`Sign-in codes for "${a}" will now go to ${b}.`); }
  else if (cmd === "list") { const u = listUsers(); console.log(u.length ? u.map((x) => `${x.username}\t${x.email}\t(created ${x.created_at})`).join("\n") : "No users yet."); }
  else if (cmd === "remove" && a) console.log(removeUser(a) ? `Removed "${a}".` : `No such user "${a}".`);
  else usage();
} catch (e) { console.error("Error:", e.message); process.exit(1); }
process.exit(0);
