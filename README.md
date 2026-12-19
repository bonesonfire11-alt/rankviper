# directory-launcher

Directory-submission agent — the engine **and the product** behind a market-leading-style service. A Playwright agent that finds the submission flow on each directory, fills forms from a per-site listing kit, solves CAPTCHAs (free self-hosted ALTCHA solver + CapSolver/2Captcha fallback), reads verification emails (IMAP) and auto-clicks confirm links, stops at paywalls, and records screenshot proof for every attempt.

## The SaaS product (server/ + web/)

- **`server/api.mjs`** — Express API + static site: `POST /api/preview` (paste URL → generated kit + matched-dir counts), `POST /api/orders`, `GET /api/orders/:publicId` (live status), `/runs/*` screenshot proof hosting, `/api/webhooks/payment` (HMAC-verified → mark paid), `/api/admin/*`.
- **`server/worker.mjs`** — polls Postgres for `queued` orders (`FOR UPDATE SKIP LOCKED` — multiple workers OK), launches one browser per order, runs directories sequentially, writes per-directory status + proof back to `submissions` rows.
- **`server/plans.mjs`** — SKUs: **Starter $39** (50 verified, tier 1–2) · **Growth $79** (all ~132 verified + country packs) · **Pro $129** (Growth + concierge manual claims + AI-citation copy) · **Volume $149** (+ tier-3 bonus pack, honestly labeled).
- **`server/kitgen.mjs`** — generates a customer kit from any URL (title/meta/og/h1/email/phone/socials → descriptions in 3 lengths). LLM polish hook ready.
- **`server/queue.mjs`** — order lifecycle: `pending_payment → queued → running → done`; `submissions` rows per directory.
- **`web/index.html`** — landing page: free URL preview → 4 pricing cards → order → checkout/dashboard.
- **`web/order.html`** — customer dashboard at `/o/<publicId>`: progress bar, per-directory status pills, notes, screenshot thumbnails. Polls every 5s.
- **DB** — Neon Postgres (project `directory-launcher`, db `launcher`): `customers`, `sites`, `orders`, `submissions`. Schema auto-init on boot.

### Run the product

```sh
cp .env.example .env   # fill DATABASE_URL etc.
node cli.mjs server    # API + website on :4321
node cli.mjs worker    # order-processing worker (separate process/host)
```

Customer flow: paste URL → preview → pay (checkout link per SKU / webhook marks paid) → worker runs → live dashboard with screenshot proof.

### Bulk import + drip scheduling

- **`POST /api/admin/import`** — Excel `.xlsx` or CSV of customer URLs after payment confirmation. Columns: `url` (required), `email`, `sku`, `country`, `days`. Each row → an order, queued.
- **`days` field** — spreads that order's submissions evenly across N days (`submissions.run_after` + jitter). The worker only runs submissions whose time has come; the order shows `scheduled` until done.
- **`POST /api/admin/run-now/:publicId`** — clears the drip schedule, runs immediately.
- **`/admin`** — admin UI: bulk import form, order table, mark-paid / run-now buttons, links to each customer dashboard.
- **Manual workbench** (`/admin` top section) — `manual-targets.json` holds ~149 curated high-DA targets (citations, directories, niche, startup/tech, profiles, guest posts). `GET /api/admin/manual/:publicId` returns order + copy-kit + targets merged with submission status; `POST .../record` upserts a submissions row (`variant:{manual:true}`) so hand-done work lands on the customer dashboard; `POST .../queue` {domains[]} inserts `queued` rows (submit URL stashed in `check_url`) for the automated agent; `GET /api/admin/captcha-helper.user.js` emits a Tampermonkey script that auto-solves reCAPTCHA/hCaptcha/Turnstile via DL_CAPSOLVER_KEY/DL_2CAPTCHA_KEY during manual work.
- **Realtime kit** — the worker re-scrapes the customer's live site at run start (signup email preserved for account continuity).

## Free CAPTCHA solver (solver/)

`solver/server.py` — FastAPI sidecar exposing `POST /solve-auto`. Solves **ALTCHA natively** (SHA-256 PoW — free, instant); proxies reCAPTCHA/hCaptcha/Turnstile to an upstream vision solver (`UPSTREAM_SOLVER`) when set. Docker compose included. Set `DL_SOLVER_URL=http://localhost:8100`.

## Product layers

- **Verified directory DB** (`directories.json` + `probe-results.json`) — every target probed 1-by-1: alive, submit URL discovered, field inventory captured, blockers tagged (captcha/account/paywall/google-signin). `tier` = value, `segments` = which customer types it fits.
- **Kits** (`kits/<site>.json`) — one per customer/site: taglines, descriptions, categories, contact block, assets.
- **Engine** (`src/run.mjs`) — discover → register → fill → solve → submit → proof. Statuses in `submissions.json`.
- **Inbox** (`src/inbox.mjs`) — IMAP reader; `confirm` command finds verification mails and clicks the link. For the product: one catch-all mailbox on our domain (`signup+dir-customer@ourdomain.com`).
- **Solver** (`src/captcha.mjs`) — ALTCHA via free self-hosted solver (`DL_SOLVER_URL`); reCAPTCHA v2 / hCaptcha / Turnstile via CapSolver/2Captcha (`DL_CAPSOLVER_KEY` / `DL_2CAPTCHA_KEY`).

## Guest posting & outreach (data/ + src/pitch.mjs)

`data/outreach-targets.json` — 20 curated targets: guest-post sites (HackerNoon, DZone, B2C…), self-publish platforms with canonical-link support (dev.to, Hashnode, Medium), launch boards, communities, HARO-style journalist queries. `node cli.mjs pitch --site <id>` generates a tailored pitch email per target from the kit.

## Remaining ops to go live

1. Register product domain + catch-all mailbox (Zoho ~$1/mo or cPanel) → `DL_IMAP_*` + `SIGNUP_EMAIL_MODE=plus`.
2. Deploy `solver/` (docker compose) → `DL_SOLVER_URL`. Optional CapSolver credits as fallback.
3. Create payment links (Dodo/Stripe) per SKU → `CHECKOUT_URL_*` + `PAYMENT_WEBHOOK_SECRET` on the webhook.
4. Point domain at wherever `server` runs; run `worker` on a stable IP/cloud VM.
5. Optional: import the incumbent's public ~1,379-dir list as a "volume pack" — but only as honestly-labeled padding.

## Layout

- `directories.json` — target list (~120 curated dirs: review platforms, US citations, startup DBs, software catalogs, deal sites, general web dirs). Entries: `{name, domain, category, fit, auth, notes}`. `auth: manual` = claim flows skipped by auto runs (BBB, Yelp, Bing Places…).
- `kits/<site>.json` — the listing kit: name, URL, taglines, descriptions (short/medium/long), categories, contact block, logo + screenshot assets.
- `kits/assets/` — logo + homepage screenshots used for upload fields.
- `submissions.json` — state per site: status, note, account email used, result URL, screenshot path.
- `runs/<site>-<timestamp>/` — proof screenshots per run, one file per directory.

## Commands

```sh
node cli.mjs list [--category review|citation|startup|catalog|deals|webdir] [--fit high|med|low]

node cli.mjs run --site topantivirussales \
    [--only "LinkCentre,Viesearch"] \   # specific dirs
    [--category citation] \             # or a whole category
    [--limit 10] [--headed] \           # headed = watch the browser
    [--interactive] \                   # pause on CAPTCHA for human solve
    [--retry-all]                       # include already-submitted dirs

node cli.mjs status --site topantivirussales   # grouped by status
node cli.mjs check --site topantivirussales    # re-check: is the listing live? dofollow?
node cli.mjs assets --site topantivirussales   # regenerate homepage screenshots
```

## Statuses

`submitted` (new confirmation text seen) · `awaiting-email` (verify link sent to kit email — check the inbox, click it, then `check` later) · `needs-manual` (CAPTCHA — rerun with `--headed --interactive` to solve it yourself) · `blocked` (bot wall) · `error-shown` (page rejected — look at the screenshot) · `unclear` (verify by hand) · `no-form` / `no-submit-found` / `failed`.

## How it works

1. Loads the kit for `--site`.
2. For each directory: opens the domain (or `submitUrl` if known), finds the submit/add/claim link (`src/discover.mjs`), dismisses cookie popups, maps every visible field to kit values by label/name/placeholder signature (`src/fill.mjs`), checks terms boxes, uploads logo/screenshot to file inputs, picks matching options in selects, then clicks the form's submit control.
3. Multi-step: up to 4 fill→submit rounds (covers "create account then submit listing" flows). Success only counts when NEW confirmation text appears after clicking — pre-existing "Submit your site" copy doesn't count.
4. Signup emails use `kit.contact.email` by default (`signupEmailMode: "plain"`). Set to `"plus"` only if your mail host supports `contact+dir@domain` tagging. Passwords are deterministic per directory (HMAC of `DL_SECRET` env var) — nothing stored.

## Honest limits (learned from competitor's own numbers)

- Expect roughly 1 real *live* listing per 6-8 "accepted" submissions; dofollow share is lower still. Directories publish on their own schedule — run `check` a week later.
- `manual`-auth directories (BBB, Yelp, Apple, Bing, Crunchbase, Nextdoor, YP) are claim flows — do those by hand; they're the highest-value ones anyway.
- Directories that require Google sign-in, badges on your site, or payment are out of scope.
- This builds citation/coverage surface and AI-chat citation fodder, not rankings. Google treats mass directory links as link spam — the quality tail matters; junk general dirs are at `fit: low` for a reason.
