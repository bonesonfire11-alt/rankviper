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
- Recurring SKUs carry `annualCents` (10-for-12); POST /api/orders accepts billing:'annual' → Stripe interval 'year'; orders.billing_interval drives retry-checkout + invoice.paid renewal length.
- Agency: sku 'agency' sets customers.is_agency at markPaid → orderStatus whitelabel is order.whitelabel OR is_agency; GET /api/orders/:pid/portfolio lists all the customer's orders.
- Referrals: GET /api/orders/:pid/referral lazily mints a Stripe promotion code RV-XXXXXXXX ($15 off once); checkout has allow_promotion_codes; webhook resolves redeemed promo → ops alert for the $15 credit. NOTE: current Stripe API needs promotion[type]=coupon + promotion[coupon] (plain `coupon` param is rejected).
- seqmail LEADS pass nurtures free-sku customers with no paid order (n1/n2/n3 at day 1/4/9); 'recover' nudges expired orders.
- content_sites platform='static' publishes articles as HTML files into static_dir (ops sets via POST /api/ops/content-static/:siteId {dir, base}); writes index.json manifest; used for self-host dogfooding.
- /ai-stats/ + GET /api/ai-stats: public aggregates over geo_checks (mention rate per engine, share-of-voice). Rebuild page via scripts/build-ai-stats.mjs.
- Devin-as-fulfillment by access lane: github → fixrunner clones repo (GIT: marker), devin commits+pushes; ftp → devin lftp files down/back up itself (host/user/pass/webroot in prompt); ghost → devin posts via Ghost Admin API JWT; wordpress/shopify/joomla → CMS REST. agentPrompt has per-lane branches (ftp/git). Article lanes: github writes .md into content/blog/, ftp uploads blog/<slug>/index.html, ghost posts live. github/ftp/ghost ALWAYS route to agent lane (no API publishTo). POST /api/content/sites auto-fires planKeywords on connect; POST /api/orders/:id/access fires applyAutoFixes.
- Unified customer dashboard: web/account.html is THE dashboard — modules gate on /api/auth/me entitlements {content,guard,monitor,agency,paid,stripe,has_sites}; locked modules render dimmed with upgrade CTA. Content management (sites/articles/guard/detect) is embedded inline; web/content.html is now a redirect. POST /api/billing/portal {publicId} mints a Stripe portal session for owned orders.
- GET /api/content/detect-platform fingerprints ~25 platforms → {platform, access: api|git|ftp|hosted, hint}. api: wordpress/shopify/joomla/ghost. git: nextjs/nuxt/gatsby/astro/hugo/jekyll. ftp: drupal/magento/prestashop/opencart/typo3/modx/php-custom(X-Powered-By PHP)/static-html. hosted: wix/squarespace/webflow/weebly/framer/builder/bigcommerce/hubspot/blogger/jimdo/carrd. UIs key off access lane first, name second. Public order-scoped: GET /api/orders/:pid/detect-platform. Gotcha: "mage-" regex false-positive'd on "image-*" attrs — keep fingerprints specific.
- Ad landing pages: /lp/{ai-seo,directory-submissions,free-listings,agency}/ via scripts/build-lp.mjs — stripped nav + slim footer (no exit links), noindex/nofollow + robots.txt Disallow:/lp/, lead forms POST /api/orders with `source=lp-<slug>[/<utm_source>]` (POST accepts `source` → orders.source for ad attribution). LPs are for paid traffic — never link them from the site or sitemap.
- Dogfooding: our own growth order 0gcz689t (ops@rankviper.com) submits rankviper.com to the real directory catalog.
- Secrets never in the public repo — backup repo is private; `.env`, `.cloudflared/`, `runs/` stay local+backup only.

- Consent model: connecting credentials requires explicit consent — POST /api/orders/:pid/access {consent:true} → site_access.consent_at; POST /api/content/sites requires consent for any non-manual platform → content_sites.consent_at. Revocation is real deletion: DELETE /api/orders/:pid/access removes the site_access row; POST /api/content/sites/:id/disconnect nulls all creds + stops autopilot (keeps article history).
- Connect flow: Connect → authorize modal (explicit consent) → testAccess() verifies creds live per platform (WP REST basic-auth, Shopify /shop.json, Joomla bearer, Ghost JWT minted via crypto, GitHub repo permissions.push, FTP raw-socket USER/PASS→230, other=admin URL reachable) → save or return {reason,fix} for the retry UI. Failures show reason+fix+retry; persistent failures point at the "other"/admin-panel-login lane (agent logs into the backend directly; admin creds also unlock WP REST basic-auth on most hosts). accessStatus/order card shows "✓ Website connected" + verified detail.
- Stale-credential detector: job results matching AUTH_RE (401/403/530/auth fail) flip site_access.status→stale or content_sites.access_status→stale and fire sendReconnectEmail once (status is the re-send guard). Dashboards show an amber "connection broken — reconnect" banner. Hooked in /api/ops/fix/job/:id/done + sitefixer wp-rest failures + failAgentArticle.
- Live chat: chat_messages(thread,sender,body,read_at). Threads o:<publicId> (order dash, public) / c:<customerId> (account, session-scoped). web/assets/chat.js floating widget → RVChat.init(thread). Ops console lives in admin.html Live chat section: threads w/ unread badges, /api/ops/chat*/:thread reply + /info (order/customer context). NEVER brand the engineer as Devin anywhere customer-facing — always "RankViper".
- Business-details intake (order dashboard): INFO_FIELDS modal prefills from kit, marks kit_gaps fields "· missing", POSTs to /api/orders/:pid/info → mergeKitInfo into sites.kit (feeds submissions/NAP/concierge/articles). Auto-opens ONCE when gaps exist + status is running; dismiss POSTs {intake_dismissed:true} → kit.intakeDismissed stops future auto-opens. Persistent card + NAP "update details" button stay. Gotcha seen live: kit_gaps occasionally arrives as nested arrays in a tick — recompute per tick, never cache.
- Shared site connection (account dashboard): POST /api/account/connect {domain,platform,fields,consent} → testAccess → upserts content_sites row (autopilot+publish on) AND fans same creds out via saveAccess to every paid fix-plan order on that domain (fires applyAutoFixes). GET /api/account/connection returns the shared state + ordersLinked. POST /api/account/disconnect {domain} clears BOTH lanes. GET /api/account/cards = one-shot summary for the product-card grid {submissions,citations,onpage,content,monitor,siteguard} — submissions.progress=done/total from submissions table, citations from concierge_tasks, onpage from fix_runs+fix_jobs+sites.audit.fixPlan. TEST_FIELDS map: form sends wpUrl/wpUser/wpAppPassword but testAccess/encData want siteUrl/username/appPassword — 'other' needs adminUrl+username+password+notes.
- Account dashboard layout: Site Connection card (the ONE connect — gates On-Page + Content Pilot cards until verified) → 6-card product grid (locked → lockCard w/ buy CTA → /#pricing) → Content Pilot manager section → agency/referral/billing/reports.
- /api/precheck returns matches{starter,growth,offpage,full,bundle}=matchDirs counts vs detected niche — homepage intake modal + pre-checkout banner show "N real directories match your niche" BEFORE payment.

## Blog system (added 2026-12-24)

- rankviper.com is connected as its own content_site (platform `static`, static_dir `web/blog`, cadence daily [0-6], ops_gate=false) — the autopilot dogfoods its own pipeline on our domain.
- `publishStatic` renders through `web/blog/_template.html` (branded shell) — placeholders `{{title}} {{meta}} {{content}} {{schema}} {{date}} {{url}}`, substitution is split/join so `$` in content survives. `_index-template.html` with `{{items}}` regenerates the listing page on every publish; article URLs auto-inject into `web/sitemap.xml` (idempotent insert-if-missing).
- Templates are built by `scripts/build-blog-templates.mjs` through the shared shell — **re-run it after any shell.mjs design change** or the blog drifts off-design. Never hand-edit `_template.html`/`_index-template.html` output.
- Article layout doctrine: wide 2-col grid (content + sticky sidebar), sidebar CTAs = free scan + content autopilot + tools, end-of-article CTA card. Same conversion pattern as the user's other 8 sites.
- `restart-fixrunner.bat` exists now — fixrunner can't be restarted inline from git-bash (`start` misfires); use `cmd //c restart-fixrunner.bat`. Watchdog covers it too but its restart logs a cosmetic `spawnSync ETIMEDOUT` even when the process actually starts — check PID before assuming failure.
- `FIX_MODEL=swe-2-1-high` in .env — article/fix quality model (free on the user's plan). Default `swe` is weaker.
- Keyword pipeline: `planKeywords(siteId)` → fix_jobs kind='keywords' → devin researches 30 long-tail keywords → auto-planned + scheduled. First batch schedules starting day+1; to publish same-day, UPDATE content_articles SET scheduled_for=current_date.
- Ops brief on the site row injects editorial instructions into every article prompt — the quality bar lives there (1800-2200 words, plain US small-business language, RankViper mentioned max once).
