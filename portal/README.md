# Job Board (admin portal)

A private kanban board for tracking jobs: create jobs, add tasks, drag jobs through
New enquiry → Quoted → Booked → In progress → Done, and get email alerts via [Resend](https://resend.com).
The server needs Node 22.5+ (built-in SQLite and HTTP) and has two runtime dependencies: the Anthropic SDK (only for the optional AI helper) and pdfkit (the PDF attachments). The screens are a React + TypeScript app in `web/`, built with Vite into `web/dist`, which the server serves.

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

## Square payments
Accounting → **Square** lists card payments and Square's bank deposits (read-only; synced every 15 minutes). From the day it is first switched on, each payment is counted as a sale, Square's fee as an expense, refunds are taken off, and the matching bank deposit is marked **Transfer** so nothing is counted twice. Earlier payments are shown but not added, because past figures already include the deposits.

## Customer and contractor portals
Two more sign-ins sit beside the admin, at `/customer` and `/contractor`. To give them their own addresses, point `customer.<domain>` and `contractor.<domain>` at this server and set `CUSTOMER_HOST` and `CONTRACTOR_HOST` to those names. On those hosts only the portal page and its own API answer; the admin doesn't.
- **Signing in:** an email address, then a 6-digit emailed code. There are no passwords. Sessions last 30 days.
- **Customers** can sign in with any email. They see only the jobs, invoices and bookings that carry that email: job progress, contractor updates, report PDFs, invoices (paid by card on the invoice page) and a "Book a visit" form (the same paid booking as the website).
- **Contractors sign themselves up** (the "Sign up here" link, or Google), or you add them (Jobs → Contractors). A contractor who signs up can sign in straight away but sees no jobs until you press **Approve** in Jobs → Contractors; you get an email for each sign-up.
- **Google sign-in** (optional, both portals): in Google Cloud Console → APIs & Services → Credentials, create an OAuth client ID (Web application) and add these authorised redirect URIs: `https://<admin address>/api/p/contractor/google/callback`, `https://<admin address>/api/p/customer/google/callback`, plus `https://<CUSTOMER_HOST>/api/p/customer/google/callback` if you use that host. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`; the "Continue with Google" button appears once both are set.
- **Contractors you add yourself** are approved straight away.
- **Calendars:** each approved contractor can press "Get my calendar link" in their portal and subscribe in Google, Apple or Outlook Calendar; it shows their jobs on their due dates. Jobs → **Calendar** gives you one link with every job. Jobs without a due date don't appear. A link is a secret: making a new one stops the old one. Google refreshes subscribed calendars every few hours; Apple and Outlook sooner.
- **Jobs for contractors:** on a job, choose the contractor and set the **price to invoice**. Contractors see only the address, date and your notes, never the customer's name, phone, email or the customer price (so keep customer contact details out of the notes). At the visit they pick all their photos at once, remove any wrong ones, and press **Job done**. That locks the photos, moves the job to In progress and emails you "Photos in, report needed"; the card shows 📷 until the report goes out.
- **Contractor pay and invoices:** set **Contractor pay** on the job (separate from the customer price, which they never see). The contractor presses **Accept job**, adds photos, then **Job done**, and their invoice to you is made automatically from their **Profile** (logo, name, address, bank details; VAT is added if they gave a VAT number). Jobs → **To pay** lists what you owe, to view and mark paid. If their profile is incomplete, the job waits there and the invoice is made when they save it. Changing the pay or contractor on an unfinished job needs accepting again.
- **Contractor emails, dates and notes:** contractors are emailed when their account is set up or approved, and each time you give them a job, with a link to their dashboard. There they can **Reschedule** a job (the date changes straight away and you're emailed; the customer isn't told) and leave **notes** for you, which customers never see.
- **On phones:** both portals can be added to the home screen as an app (☰ → Add to your phone). Nothing is stored on the phone, so it needs a signal.
- **You send the report:** open the job, **Download all photos (zip)**, write the report, then **Send report** with the PDF. The customer is emailed and downloads it from their account (they never see the raw photos), the job moves to Done, and if it has a price the invoice is issued with it. Sending another report later never invoices twice.

## Reminders
At 9am and 4pm UK time `NOTIFY_TO` gets one email listing open enquiries (until turned into a job or marked Lost; a later "Follow up on" date pauses one) and unfinished jobs with no contractor.

## Email
- **Alerts to you** (`NOTIFY_TO`): job created, job moved, task added, task completed. Choose which with `NOTIFY_EVENTS`.
- **Updates to customers**: open a job, write a message, press "Email customer" (needs a customer email on the job).
- Every email attempt (sent / failed / skipped) is logged per job in the job screen.
- `FROM_EMAIL` must be on a domain you've verified in Resend. Until then use `onboarding@resend.dev`,
  which Resend only delivers to the email address of your own Resend account.

## Replies and drafted answers
- Each new website, chat or phone enquiry with an email address gets a draft on the lead asking only for what is missing (phone, full postcode, description, photos). Nothing is sent to a customer until you press **Send reply**.
- With `INBOUND_ADDRESS` set, customers reply to that address. The portal forwards each reply to `NOTIFY_TO`, saves the text and photos on the lead and drafts the next message. Prices, dates, complaints, emergencies and anything asked for twice are flagged for a person instead.
- Setup: a Resend receiving domain (MX record on a subdomain, never the root), then `INBOUND_ADDRESS` on that domain, and a Resend `email.received` webhook to `/api/inbound/resend`. Set the variable only after the domain verifies, or replies bounce.

## Security notes
- HttpOnly SameSite=Strict session cookie; 5 failed attempts / 15 min per IP and per username (note: that also means someone can briefly lock out a username they know). Behind a reverse proxy set `TRUST_PROXY=1` so limits use the real client IP.
- Set `COOKIE_SECURE=1` and serve over HTTPS when deployed (e.g. behind Caddy/nginx or a platform's TLS). Do not expose plain HTTP to the internet.
- `.env` holds secrets and is gitignored. If the Resend key is ever shared in chat or committed, rotate it in the Resend dashboard.
- Runs one process with a local SQLite file, so deploy it to a host with a persistent disk (a VPS, Fly.io volume, Railway volume), not a serverless platform.

## Revolut bank feed

On Revolut's Free plan there is no API, so import a statement CSV (Transactions → Import bank CSV). It understands Revolut Business exports: it uses the completed date, the Amount column, leaves out lines that aren't completed, and reads the Reference column. Any payment whose reference names one issued invoice (and fits what is owed) is matched to it. Fees aren't in that file, so add them by hand if you want them in the books.

On a paid plan the portal can also pull payments from a Revolut Business account into Accounting → Transactions.

1. In Revolut Business open the **API Console** and create an API key. Give it **read-only** access to Accounts and Transactions. Don't give it payment permissions and don't enable signing.
2. Set `REVOLUT_API_KEY` (and `REVOLUT_ENV=sandbox` while testing) in the portal's environment, then restart.
3. Open Accounting → Transactions. The strip at the top shows the feed; **Sync now** pulls immediately, and it also runs every 15 minutes (`REVOLUT_SYNC_MINUTES`).

How it behaves:
- Only **completed GBP** lines are imported. Pending ones arrive once they settle. Other currencies, exchanges and moves between your own Revolut pots are skipped, and fees become their own "Bank charges" line.
- A payment that mentions an issued invoice's number in its reference (`INV-0001`, `inv0001`) is matched to that invoice automatically, as long as it names just one invoice and isn't more than is owed. Everything else lands in "needs a category".
- The first sync looks back 90 days, and each later one re-reads the last 7 days, so late-settling payments aren't missed. Each bank line is stored once however many times it is read.
- Lines from the bank can be categorised and matched, but not edited or deleted (a deleted line would just sync back).
- If you also import a CSV of the same period you will get duplicates. Use one or the other for a given period.

## Filling things in for you

- **Import bank CSV needs no setup.** It works out which column is which. Revolut Business files are recognised by rule; for any other bank layout, the AI helper (below) works the columns out from the headings and a few rows. The column pickers only appear if neither can tell.
- **Fill in categories** (Transactions page, and offered straight after an import) suggests a category for every line without one. First it reuses what you did before for the same payee (first two words, same direction), which needs no AI. Whatever is left goes to the AI helper if it's switched on. You see the list, untick or change anything, then press Apply. Nothing is saved before that.
- **The AI helper is optional** and switched on by setting `ANTHROPIC_API_KEY`. It only returns suggestions: the model is given no tools, can't read or change the database, and its answers are checked against the fixed category list (and money in can't become an expense). What it is sent: column headings and up to 6 sample rows of a bank file, or the description and amount of lines needing a category. Customer names that appear in bank descriptions are therefore sent to Anthropic when it's on. The portal stores none of this. `ASSIST_MODEL` changes the model (default `claude-haiku-5-5`, a fraction of a penny for a month of lines).
