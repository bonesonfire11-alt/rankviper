# Product plan — directory-submission SaaS ("launch" service)

Working name: TBD. Engine: `directory-launcher` (this repo).

## What we're selling, honestly

A **visibility footprint service**: agents list a customer's site on verified directories, claim the profiles that matter, and prove every one with a screenshot. The real benefits, in order of actual impact:

1. **AI-chat citations (GEO)** — ChatGPT/Perplexity/Google AI Overviews cite directory listings when describing a brand. This is the genuinely new channel and the incumbent's proof shows it working. Cheapest possible benefit to deliver, biggest differentiator.
2. **Brand-SERP ownership** — searching the brand name returns pages the customer controls (their listings), not nothing.
3. **Dofollow citations** — modest link equity; real, but not a ranking engine on its own.
4. **Referral trickle** — a handful of directories (Product Hunt, Trustpilot, review sites, deal sites) send real visitors; most don't. We sell "presence", not traffic promises.
5. **Foundation for everything else** — citations are table stakes for local SEO and entity-building.

What we will NOT claim: guaranteed rankings, guaranteed traffic, "SEO results". the incumbent makes this same honest split and it's part of why they're trusted.

## The layers (product surface)

| Layer | Delivery | Notes |
|---|---|---|
| Free preview | Paste URL → instant match report (dirs by segment + sample copy) | Conversion hook — the incumbent's #1 funnel |
| Verified submissions | Agent auto-submits to the ~100 verified dirs matching the customer's segment | The core engine |
| Country packs | Segment-filtered submissions: UK/CA/AU/IN/DE/FR/US sets | `countries` field on every entry |
| Concierge claims | Human-assisted claim flows: BBB, Yelp, GBP, Crunchbase, Trustpilot, Wikidata | Highest value, needs a human for verification steps — sell as premium |
| Email handling | Our inboxes (catch-all domain), auto-confirm links via IMAP | Built (`src/inbox.mjs`) |
| Proof | Screenshot per submission + status dashboard + recheck (`check` for live/dofollow) | Built |
| Guarantees | "X accepted in 48h or refund" — only counts we control | the incumbent's model; keep numbers conservative |

## Directory asset (verified, not theoretical)

- `directories.json` — 229 targets: 7 countries, 6 categories, tiers + segments + fit
- `probe-results.json` — every target audited 1-by-1: **101 confirmed working** (submit page + field map captured), 31 no-public-path, 21 bot-walled, 8 paid-only, dead pruned
- `verified-directories.json` — the sellable set: tier1 14 / tier2 42 / tier3 45, with requires flags (account/captcha/google-signin/paid-tiers)
- the incumbent's public 1,379-name list can be imported as a tier-3 "volume pack" later — 85% of it is sub-2-year-old AI-nav sites; it's padding, not value. If we ever sell a "1,000+" SKU, label it honestly.

## CAPTCHA strategy (free-first, paid-fallback)

| Type | Free path | Fallback |
|---|---|---|
| Cloudflare Turnstile | `captcha-skill` (Camoufox browser pool — also yields cf_clearance cookie for bot walls) | CapSolver `AntiTurnstile` ~$0.003 |
| reCAPTCHA v2 | `universal-captcha-solver` (YOLO vision + audio fallback) | CapSolver/2Captcha ~$0.003 |
| hCaptcha | universal-captcha-solver | CapSolver |
| ALTCHA/PoW | universal-captcha-solver (native) | — |
| Image/text math | universal-captcha-solver (ddddocr) | — |
| Google sign-in | n/a — premium manual add-on | — |

Engine already supports `DL_SOLVER_URL` (self-hosted HTTP), `DL_CAPSOLVER_KEY`, `DL_2CAPTCHA_KEY` — priority order is configurable. Solver runs as a small Python service on the same VM as the browser workers (Docker compose in a later step).

## Account/email infra (the "our inboxes" moat)

- Buy a product domain; set up catch-all mailbox (Zoho Mail $1/user or cPanel hosting).
- Every (customer, directory) pair gets `signup+<dir>-<orderid>@domain`.
- `confirm` command polls INBOX, extracts verify/confirm links, clicks → `email-confirmed`.
- Deterministic per-directory passwords (HMAC) — nothing sensitive stored.
- Keep customer-facing option: "your own email" for businesses that want the accounts.

## Product tiers (vs the incumbent $249 / alt-bulk-tool $2.99×1200)

| SKU | Price | Contents |
|---|---|---|
| Free check | $0 | Instant matched-dir report + sample listing copy (lead gen) |
| Starter | $39 | 50 verified dirs (tier 1+2 first), proof dashboard, email handling |
| Growth | $79 | All ~101 verified + country pack + dofollow recheck report at day 14 |
| Pro | $129 | Growth + concierge claims (BBB/Yelp/Crunchbase/Trustpilot + GBP-eligible local) + AI-citation write-up on the top 20 |
| Volume | $149 | Pro + tier-3 volume pack (label honestly: "up to 500 low-authority additions") |

Margins: CapSolver ~$2-4/order, browser compute ~$1-3, email/domain ~$1 — healthy on any tier. Manual concierge costs human time (~30-60 min/order) — price accordingly.

## Problems → solutions (learned by building, not guessing)

| Problem | Evidence | Solution |
|---|---|---|
| Directories die/park domains | 15 of 178 dead on first probe | Continuous re-probe (`probe --reprobe`), status taxonomy keeps list honest |
| Bot walls (Cloudflare/DataDome) | 21 dirs blocked headless | Stealth done; captcha-skill yields cf_clearance; headed browser pool; residential IP if needed |
| CAPTCHAs | 19 verified dirs have them | Free solver stack + paid fallback (built) |
| Email verification loops | Real (Viesearch hit it live) | Catch-all + IMAP auto-confirm (built) |
| Paid-upsell traps | Viesearch pushed $12 express to cart | Paywall guard refuses payment controls (built) |
| Forms reject URLs/emails in copy | Viesearch validator | Sanitized descriptions in kits (built) |
| Claim flows need human identity | BBB/Yelp/Apple | Concierge tier — real human does verification steps; never fake-identity automate |
| Google link-spam exposure | the incumbent review + Google policy | Free-listing only, tier-filtered defaults, no badge-required dirs, honest marketing |
| "1,200 listings" race to the bottom | the incumbent's list is 85% young AI-nav sites | Compete on *verified* + proof + price, not count inflation |
| Google-signin dirs | 13 verified | Premium manual add-on (customer's own Google) — same as the incumbent's $39 add-on |

## Differentiation vs the incumbent/alt-bulk-tool/alt-dir-tool

- **Country packs** — nobody leads with UK/CA/AU/IN/DE/FR segmentation
- **Verified set transparency** — publish the live probed list; trust through receipts
- **Free-first CAPTCHA + proof screenshots** = margin + credibility
- **Cheaper entry** ($39 vs $99+) for the same honest outcome
- Optional **backlink-exchange network** later (RankYak's model): niche-matched cross-links between consenting customers — seedable with our own ~15 properties first

## Roadmap

1. ✅ Engine, probe, verified DB, inbox auto-confirm, solver hooks, paywall guard
2. ⏳ Infra: product domain + catch-all mailbox, solver service deploy, run VM
3. ⏳ Multi-tenant: kit-per-order + Postgres state + BullMQ worker pool + runs on schedule
4. ⏳ Storefront: landing page, free-preview flow, Dodo/Stripe checkout, proof dashboard (status + screenshots per dir)
5. ⏳ Concierge ops flow for manual claims + Google-signin premium add-on
6. ⏳ Phase 2 adds: guest-post marketplace lite (curated write-for-us DB), link-exchange network, content add-on (RankYak-style is a separate product — don't blur the scope)

---

## Build status — product shipped (2026-12-17)

- [x] Neon Postgres backend (project `aged-lab-17851230`, db `launcher`): customers / sites / orders / submissions
- [x] `server/api.mjs` — preview, orders, status, payment webhook (HMAC), admin, proof hosting
- [x] `server/worker.mjs` — Postgres queue (SKIP LOCKED), one browser per order, sequential dirs
- [x] `server/kitgen.mjs` — auto kit generation from URL
- [x] `web/index.html` landing + `web/order.html` live dashboard (`/o/<publicId>`)
- [x] `solver/` — free ALTCHA solver service (native PoW) + upstream proxy hook
- [x] `src/captcha.mjs` — ALTCHA detection + injection path
- [x] `data/outreach-targets.json` + `src/pitch.mjs` — guest-post targets + pitch generator
- [x] `cli.mjs` — `server`, `worker`, `kit <url>`, `pitch` commands
- [x] E2E verified: preview → order → worker → dashboard (order `qgbhtgm5`, 93 dirs)

### Still ops-side (can't be coded)
- [ ] Product domain + catch-all mailbox → `DL_IMAP_*`, `SIGNUP_EMAIL_MODE=plus`
- [ ] Deploy solver container → `DL_SOLVER_URL` (ALTCHA free today; upstream vision solver optional)
- [ ] Payment links per SKU → `CHECKOUT_URL_*` + `PAYMENT_WEBHOOK_SECRET`
- [ ] Deploy server+worker to a VM with stable IP; point domain
- [ ] Optional: LLM polish pass in kitgen (Anthropic/OpenRouter) for description quality

### Round 3 — the incumbent-beating features shipped
- [x] Live-link verification engine (`server/recheck.mjs`) — fetches every recorded listing URL, checks link presence + rel=dofollow; status `live`/`dropped` + `alerts` table
- [x] IndexNow pings on verified-live URLs (`src/indexer.mjs`, `INDEXNOW_KEY`)
- [x] Monitoring windows per plan (`monitorDays`: starter 14 / growth 30 / pro 90) — weekly re-checks, drop alerts
- [x] AI citation before/after (`server/geo.mjs`, `geo_checks` table) — 10 buyer queries via OpenRouter/Anthropic, day-0 baseline auto-runs at order start, day-30 auto-scheduled
- [x] Review-link pack (`server/reviewpack.mjs`, `/api/orders/:id/reviewpack`) — Trustpilot/G2/Yelp/BBB review URLs + customer email template
- [x] Content engine (`src/content.mjs`) — keyword-targeted article drafts in `content/<site>/`, LLM if keyed, outlines otherwise
- [x] Free lead-magnet SKU (`free`: 5 listings, one-per-email, IP-capped, auto-queued)
- [x] Excel/CSV bulk import + per-order `days` drip scheduling (`submissions.run_after`)
- [x] Admin ops buttons: mark-paid / run-now / recheck / geo / content
- [x] Dashboard: live+dofollow counters, GEO report line, alerts feed, reviewpack link
- [x] Landing rebuilt to the incumbent detail: nav, hero+free check, LIVE demo table (real order), category chips, dir marquee, proof gallery (real screenshots), results, how-it-works, 5 SKUs, guarantee, straight-talk, FAQ

### Round 4 — on-page audit product + bigger verified pool
- [x] `server/onpage.mjs` — 31-check pro-grade audit (technical 42 / content 25 / links 15 / performance 20 pts) → score /100 + grade A–F + per-check fix text
- [x] `POST /api/audit` — free teaser: score + group bars + top 4 issues + locked upsell
- [x] `audit` SKU ($99.99) — report generated at order creation, stored on `sites.audit`, unlocked on payment (`pending_payment` → teaser only); audit orders auto-`done` (nothing for worker to run)
- [x] `order.html` renders full audit report (score hero, group bars, all 31 checks with fix text)
- [x] Landing: "SEO score" button next to free check + audit pricing card
- [x] Directory pool: +51 candidates probed → +17 verified (ThomasNet, 411.ca, TradeKey, ProvenExpert, Bark, CanadaOne, KennstDuEinen…) → **149 verified**
- Verified: topantivirussales 98/A · avsdepot 80/B (missing sitemap, 6 H1s, 208-char meta)
- [x] Audit v2: +14 checks → **46 checks / 6 groups** — added ai-readiness (llms.txt, AI-bot robots.txt rules, FAQ schema, sameAs/entity, Q&A content, SSR, brand-title) + programmatic SEO (sitemap coverage, content hub, template patterns, URL depth/cleanliness, page base)
- [x] Pricing split: `audit` **$19.99** (report only) · `auditfix` **$99.99** (report + prioritized fix plan + support) — landing shows 2-card "Diagnose first" strip, order page renders numbered fix plan for auditfix
- Verified: avsdepot 77/B (fixPlan 19 items, order pw4fv7hn $99.99 done) · topantivirussales 96/A (order j_vyvo77 $19.99)
- [x] Human-like agent layer: `src/llm.mjs` (OpenRouter/Anthropic/OpenAI, text+vision) · `src/variants.mjs` (unique title/desc per dir — LLM rewrite, seeded spinner fallback, stored in submissions.variant) · `src/agent.mjs` (vision repair: screenshot → diagnose objection → fill/click/select fix plan → retry, max 2 rounds)
- [x] needs_info flow: kitGaps() hard/soft detection → order parks in needs_info → buyer dashboard form → POST /api/orders/:id/info merges kit + requeues
- [x] Status lifecycle: submitted → link_posted (mention) / pending_review (approval queue) / live; customer-facing labels on both dashboards; recheckRecent() every DL_RECHECK_HOURS (default 4); admin auto-refreshes 15s + expandable per-dir view
- [x] geo.mjs + content.mjs refactored onto shared llm client
- Verified: spinner variants unique per dir · kitGaps → info submit → gaps clear → queued (order pw4fv7hn)
- [x] RankViper rebrand: cyan/indigo palette (pebble-in-water ripple logo + favicon), rankviper.com as PUBLIC_BASE_URL
- [x] Keys live: OPENROUTER_API_KEY (verified: LLM variants + vision reads real screenshots) · INDEXNOW_KEY · LLM_MODEL=openai/gpt-4o-mini
- [x] Rebrand → **RankViper** (rankviper.com purchased): emerald/lime palette, viper-head logo (diamond + eyes), favicon, all surfaces
