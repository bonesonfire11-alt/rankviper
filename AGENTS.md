# RankViper — agent/operator notes

AI-citation SEO platform. Node.js (ESM, no framework beyond Express) + static HTML. Live at https://rankviper.com.

## Architecture

```
rankviper.com → Cloudflare Tunnel (cloudflared, this PC) → server/api.mjs :4321
worker:   server/worker.mjs      — order queue, rechecks, monitor, content autopilot, maintenance loop (~10 min)
runner:   tools/fixrunner.mjs    — polls /api/ops/fix/claim, runs `devin -p --model swe` per job
DB:       Neon Postgres (DATABASE_URL in .env)
Pages:    web/ (static); generated pages built by scripts/build-*.mjs through scripts/lib/shell.mjs
```

## Running services (this PC)

- `start-services.bat` starts api+worker+fixrunner; `RankViper-Services` scheduled task runs it at logon.
- `RankViper-Watchdog` (scripts/watchdog.mjs, every 10 min) restarts any dead service.
- `RankViper-Backup` (scripts/backup.mjs, daily 3am) pushes secrets+state to private repo `bonesonfire11-alt/rankviper-backup`.
- Restart helpers: `restart-api.bat`, `restart-worker.bat` (use `cmd //c restart-api.bat` — inline `start` misfires from git-bash).

## Key env vars (.env)

`DATABASE_URL`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `ADMIN_KEY`, `OPS_KEY`, `RESEND_API_KEY`, `ACCESS_ENC_KEY` (site-access creds encryption — falls back to ADMIN_KEY; set a dedicated key in prod), `PUBLIC_BASE_URL`, `ARTICLES_VIA_DEVIN=1` (articles via Devin quota, not paid LLM), `FIX_WRITES_VIA_DEVIN=1` (fixer copy items → agent lane), `INDEXNOW_KEY`, `SOCIALS` (comma-separated, build-time → Organization.sameAs).

## Ops endpoints (header `x-admin-key` or `x-ops-key`)

- `GET /api/ops/stats` — first-party pageview analytics
- `GET /api/ops/access/:publicId` — decrypted customer site creds + fix plan
- `GET /api/ops/fix/jobs` · `GET /api/ops/fix/claim` · `POST /api/ops/fix/done` — agent job queue
- `POST /api/ops/whitelabel/:publicId` — strip branding from an /o/ dashboard (agency resale)
- `GET /api/ops/guarantee` — orders vs verified-listings targets (make-good watchlist)
- `GET /api/proof-wall` (public) — anonymized verified-submission screenshots
- `GET /api/public/stats` (public) — live counters for the homepage strip
- `GET /api/orders/:id/report.pdf` — branded PDF (whitelabel-neutral when flagged)
- `POST /api/orders/:id/billing-portal` — Stripe portal session (cancel/manage)
- `POST /api/orders/:id/competitors` — set ≤3 rival domains; benchmarked on geo checks

## Devin usage (user's $20/mo subscription)

`devin auth login` on this machine is done (vijay0262@gmail.com). Headless: `devin -p --model swe`. fixrunner shells out per fix/article job; article jobs write `article.json` → `/api/ops/fix/done` → schema + publish + IndexNow. Interactive menus crash in background shells — run `devin-login.bat` in a real terminal to re-login.

## Tests (no harness — plain node scripts)

- `node tools/test-mockwp.mjs` — WP REST auto-fixer vs in-memory WordPress (all pass)
- `node tools/test-publishers.mjs` — Shopify/Joomla/webhook/WP article publishers vs mocks (all pass)
- Self-audit: `node -e "import('./server/onpage.mjs').then(m=>m.auditSite('https://rankviper.com').then(r=>console.log(r.score,r.grade)))"` (currently 94/A)

## Conventions

- Generated pages: edit `scripts/lib/shell.mjs` or the `scripts/build-*.mjs` source, never the built `web/*/index.html` output — rebuild with `node scripts/build-pages.mjs` (+build-tools/build-legal/build-visibility/build-404/build-proof/build-directories/build-vs).
- Order statuses get labels in BOTH `web/order.html` and `web/admin.html` maps.
- `content_articles.link` holds the published URL (there is NO `post_url` column — don't reintroduce it).
- `siteguard` SKU: markPaid spawns a linked `content_sites` row (order_id) → weekly guard crawl + weekly visibility score run automatically; subscription.deleted sets status='cancelled', invoice.paid re-activates.
- `geo_checks.competitors` stores per-check rival mention counts (tested against the same engine answers — free).
- SKUS with `guarantee` (starter 15/growth 40/offpage 25/full 40/bundle 60): guaranteeDue() in maintenance flags under-target orders at 60d.
- Concierge checklists (offpage/bundle) = 10 tier-1 + 5 aggregator tasks; conciergeSweep tops up missing tasks every run (idempotent) and auto-adds `nap_check_*` tasks for submissions landed 'already-listed'. ratingSweep scrapes Trustpilot/Yelp ratings weekly from task proof_url → alerts on drops >0.3.
- POST /api/orders/:publicId/retry-checkout re-mints a dead Stripe session for pending_payment/expired orders (incl monitor_addon line). seqmail 'recover' nudges expired orders at 1-7d.
- Watchdog (scripts/watchdog.mjs) covers api/worker/fixrunner + cloudflared tunnel — external probe of rankviper.com restarts a wedged tunnel. start-services.bat (logon task) starts all four.
- Secrets never in the public repo — backup repo is private; `.env`, `.cloudflared/`, `runs/` stay local+backup only.
