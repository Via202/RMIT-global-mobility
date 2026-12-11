# RMIT Global Mobility

A bilingual, dependency-free static website. Home leads to a five-section Renewal journey and a bilingual Contact interface.

## Start locally

Run this command from the project directory with Node.js installed.

```powershell
node serve.cjs
```

Open [http://127.0.0.1:4177](http://127.0.0.1:4177/). Serve the site over HTTP so the pages share language and session state and Contact can fetch `faq.json`.

## Source

- `index.html`, `renewal.html`, `contact.html` are the three pages.
- `site.css` and `site.js` provide the shared layout, navigation, and dialogs.
- `renewal.css`, `renewal.js` and `story.js` control the story layout, scrolling, envelope, folders, and trackers.
- `translations.js` holds the English and Vietnamese interface strings.
- `faq.json` stores the bilingual FAQ. `faq-assistant.js` retrieves answers from that file.
- `assets/` contains the section illustrations and logo artwork. See [ASSET_MANIFEST.md](ASSET_MANIFEST.md) for the reference mapping.

The local FAQ works without an API key and can run on a static host. It answers from the project’s Renewal guide, links to the relevant section where available, and directs unresolved questions to [mobility@rmit.edu.vn](mailto:mobility@rmit.edu.vn).

## Optional AI topic matching

1. Provide a private HTTPS classifier that accepts `POST { question, language, candidates }` and returns `{ "id": "<candidate ID or null>" }`. Use an approved service configured to select a topic ID. Displayed answers always come from the local FAQ.
2. In an environment file held outside the website root, set `RMIT_FAQ_AI_URL` and `RMIT_FAQ_API_KEY` using `.env.example` as the template. Run `node --env-file=<private-file> serve.cjs` from the project. The credential is sent server-side as a Bearer token.
3. Change the `rmit-faq-route` meta tag in `contact.html` to `content="/api/faq"`. The frontend sends only locally unmatched questions to the configured server. The server validates input, rate-limits requests, rejects common identifier patterns, times out unavailable upstreams, and accepts only known FAQ IDs.
4. For static hosting, publish the local FAQ normally. Optional classifier use requires a same-origin Node or serverless handler for `/api/faq` with its own private credentials and deployment-level rate limiting.

The optional classifier requires real configuration and provider integration testing. Repatriation is marked Coming soon.

The renewal date, forms, and application states are illustrative examples.


## Planning Hub

Open `planning.html` from the shared navigation. The bilingual checklist works on static hosting. Answers and checkmarks live in memory for the current visit. Print opens the browser print dialog, including Save as PDF. The Renewal categories are preparation suggestions from the existing guide. Repatriation is provisional until Global Mobility supplies approved rules.

### Sources

- `planning.html`, `planning.css`, `planning.js`, and `planning-copy.js` implement the UI and both languages. `planning-config.js` contains only the public backend origin.
- `planning-categories.json` defines journey options and lead times for the browser and server. `planning-dates.js` shares timezone, Gregorian date arithmetic, and email validation.
- `planning-rules.json` defines document IDs, sections, bilingual descriptions, optional `when` conditions and optional translation keys for approved guidance. Document IDs and guidance keys refer to `translations.js`. Keep stable IDs so progress survives edits to the answers. Only add a rule after Global Mobility approves its content.
- `planning-api.cjs` runs the dedicated API, `planning-server.cjs` owns the schema, verification, rate limits and delivery, and `planning-worker.cjs` performs one scheduled delivery pass. `serve.cjs` can expose the same endpoints for local testing.

### Backend and data retention

Run Node.js 22.13 or later with built-in SQLite on a single persistent server. The API and worker use the same SQLite database and WAL on a private persistent disk. SQLite access is service-account only, with no direct browser access. The reminders table stores the recipient, selected dates/category/lead time/language, consent timestamp, hashed one-use verification token, workflow status, retry lease and provider reference. The rate-limit table uses keyed digests and expiring windows. Serve over HTTPS, use a least-privilege service account, restrict disk and backup access, and encrypt the volume.

The API sends a short-lived verification link. Opening its URL shows a confirmation button. Only an explicit POST with the valid token schedules the reminder. Cancellation uses a separately signed link and deletes the record. In-progress delivery may need a short retry before cancellation. The worker claims due records atomically, records provider acceptance separately from confirmed delivery, and checks subsequent Resend status. Transient sends use bounded retries and a stable provider idempotency key inside its 24-hour validity window. Expired unverified requests are purged after at most one hour plus the worker cadence. Terminal records are purged after 30 days. Ensure backup and provider log retention are approved separately. Avoid logging request bodies, URLs containing secrets, or email addresses.

### Deploy the frontend and backend

1. Obtain client approval for the hosting region, persistent storage, retention, transactional provider, and sender identity. Verify a sending domain in Resend, add the provider's DNS records and create a key scoped to sending on that domain. Test that the key can also read the status for a message it sent. Leave Reply-To blank unless approved. Use a non-RMIT sender identity unless the client has explicitly authorized use of its domain.
2. On the backend host, copy the Planning Hub server files, categories and dates modules. Create a private environment file such as `/etc/rmit-planning.env`, readable only by the service account and administrators. Set these values there.

   | Variable | Value |
   |---|---|
   | `PLANNING_DB` | Absolute SQLite path outside the website root, e.g. `/var/lib/rmit-planning/reminders.sqlite` |
   | `PLANNING_SECRET` | Stable high-entropy secret of 32 or more characters. Generate with `openssl rand -hex 32` or a host secret manager |
   | `PLANNING_SITE_URL` | Exact public frontend directory with trailing slash, e.g. `https://ORG.github.io/REPO/`. It also determines allowed browser origin |
   | `PLANNING_RESEND_KEY` | Private approved provider credential |
   | `PLANNING_FROM` | Approved display name and verified sender mailbox |
   | `PLANNING_TIME` | Vietnam-local `HH:mm`, default `09:00` in Asia/Ho_Chi_Minh |
   | `PLANNING_REPLY_TO` | Blank or client-authorized `mobility@rmit.edu.vn` |
   | `PLANNING_BIND`, `PLANNING_PORT` | Default `127.0.0.1` and `4180`; expose HTTPS through a reverse proxy |
   | `PLANNING_TRUST_PROXY` | Enable with `1` only if the API cannot be reached directly and the reverse proxy overwrites `X-Forwarded-For` with the actual client IP |

3. Run `node --env-file=/etc/rmit-planning.env /opt/rmit-planning/planning-api.cjs` as a supervised long-running service. Configure the HTTPS reverse proxy to forward `/api/planning/` on the API hostname. Limit access to the database file and bind the API privately. Verify the browser origin matches the frontend.
4. Add a once-per-minute cron job under the same service account, using an absolute Node path, for example `* * * * * /usr/bin/node --env-file=/etc/rmit-planning.env /opt/rmit-planning/planning-worker.cjs`. Monitor worker exits and missed runs. The worker and API must use the same secret and database. Avoid changing the sender, consent links, or website URL while a delivery retry is in progress.
5. Set `apiOrigin` in `planning-config.js` to the public HTTPS backend origin, without `/api/planning`. Publish the pages, CSS, frontend JavaScript, assets and public JSON files with the existing GitHub Pages workflow. Keep `.env`, the database and server .cjs files outside the Pages publishing directory. Relative links work under the repository path. The existing refresh-to-Home behavior also applies to Planning Hub.
6. With approved test addresses only, use staging to verify both languages, expiry and one-use verification, actual delivery, receipt status, cancellation, and a due reminder sent with the browser closed. Inspect the database state and provider dashboard. The local automated check substitutes an in-memory provider and verifies scheduling without transmitting any mail: `node --test planning.test.cjs`.

Background delivery requires an independently running backend, approved provider credentials, and a real end-to-end staging test before production use.
