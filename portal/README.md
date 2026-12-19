# Job Board (admin portal)

A private kanban board for tracking jobs: create jobs, add tasks, drag jobs through
New enquiry → Quoted → Booked → In progress → Done, and get email alerts via [Resend](https://resend.com).
The server has no dependencies: it needs Node 22.5+ only (built-in SQLite and HTTP). The screens are a React + TypeScript app in `web/`, built with Vite into `web/dist`, which the server serves.

## Run
```bash
cd portal
npm run build            # builds the screens (web/dist); run again after changing anything in web/
cp .env.example .env     # then fill it in (already done on this machine)
npm run user -- add <username> <email>   # create your login (prompts for a password)
npm start                # http://localhost:3000  → redirects to /login
npm test                 # API tests (use an in-memory DB, never send real email)
```
Data lives in `portal/data/portal.db` (gitignored). Back this file up.

## Signing in
Two steps: **username + password**, then a **6-digit code emailed** to the account's address.
- Codes expire after 10 minutes, are single-use, allow 5 wrong tries, and can be re-sent (30s apart, max 3).
- Passwords are stored as salted scrypt hashes. Sessions last 7 days and are stored server-side, so signing out (or changing a password) revokes them.
- Manage people from the terminal (there is deliberately no public sign-up):
  `npm run user -- add <username> <email>` · `passwd <username>` · `list` · `remove <username>`
- With no `RESEND_API_KEY`, codes are printed in the server console instead of emailed (dev only).
- Sign-in codes use Resend too, so see the sender note below: with `onboarding@resend.dev`, only your own Resend account's email receives them.

## Email
- **Alerts to you** (`NOTIFY_TO`): job created, job moved, task added, task completed. Choose which with `NOTIFY_EVENTS`.
- **Updates to customers**: open a job, write a message, press "Email customer" (needs a customer email on the job).
- Every email attempt (sent / failed / skipped) is logged per job in the job screen.
- `FROM_EMAIL` must be on a domain you've verified in Resend. Until then use `onboarding@resend.dev`,
  which Resend only delivers to the email address of your own Resend account.

## Security notes
- HttpOnly SameSite=Strict session cookie; 5 failed attempts / 15 min per IP and per username (note: that also means someone can briefly lock out a username they know). Behind a reverse proxy set `TRUST_PROXY=1` so limits use the real client IP.
- Set `COOKIE_SECURE=1` and serve over HTTPS when deployed (e.g. behind Caddy/nginx or a platform's TLS). Do not expose plain HTTP to the internet.
- `.env` holds secrets and is gitignored. If the Resend key is ever shared in chat or committed, rotate it in the Resend dashboard.
- Runs one process with a local SQLite file, so deploy it to a host with a persistent disk (a VPS, Fly.io volume, Railway volume), not a serverless platform.
