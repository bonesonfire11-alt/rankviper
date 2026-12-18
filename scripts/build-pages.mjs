// scripts/build-pages.mjs — dedicated service/compliance pages in the shared shell.
import fs from 'node:fs';
import path from 'node:path';
import { head, nav, footer } from './lib/shell.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');

const write = (route, html) => {
  const dir = path.join(ROOT, 'web', ...route.split('/').filter(Boolean));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), html);
  console.log('built /' + route.replace(/^\/|\/$/g, '') + '/');
};

const assemble = (opts, body) =>
  head(opts) + '\n' + nav() + '\n' + body + '\n' + footer();

const hero = (label, h1, sub) => `
  <div class="max-w-6xl mx-auto px-5 pt-20 pb-14 text-center">
    <div class="max-w-3xl mx-auto">
      <div class="label" style="justify-content:center">${label}</div>
      <h1 class="mt-4 text-3xl md:text-[44px] font-medium tracking-tight leading-[1.08]">${h1}</h1>
      <p class="mt-4 text-ink-500 text-[16.5px] leading-relaxed max-w-xl mx-auto">${sub}</p>
    </div>
  </div>`;

const cta = (h2, p, btn = 'Start free scan', href = '/#pricing') => `
  <div class="max-w-6xl mx-auto px-5 pb-20">
    <div class="card p-8 text-center !border-pine-200 bg-pine-50 max-w-3xl mx-auto">
      <h2 class="text-2xl tracking-tight leading-[1.15]">${h2}</h2>
      <p class="mt-2.5 text-ink-500 text-sm max-w-md mx-auto">${p}</p>
      <a class="btn px-7 py-3 text-sm mt-5" href="${href}">${btn}</a>
    </div>
  </div>`;

const section = (label, h2, inner, white = false) => `
  <section class="py-20 ${white ? 'bg-white border-y hairline' : ''}">
    <div class="max-w-6xl mx-auto px-5">
      <div class="max-w-3xl">
        <div class="label">${label}</div>
        <h2 class="mt-3 text-2xl md:text-3xl font-medium tracking-tight leading-[1.15]">${h2}</h2>
        <div class="mt-5 text-ink-500 text-[15px] leading-relaxed space-y-4">${inner}</div>
      </div>
    </div>
  </section>`;

/* ───────────── ON-PAGE SEO ───────────── */
write('on-page-seo', assemble({
  title: 'On-Page SEO Audit & Fix Kit — 47 Checks, Plain-English Fixes | RankViper',
  desc: 'A professional on-page SEO audit that reads your site the way Google and AI crawlers do — 47 weighted checks, a prioritized fix plan, and verification after you apply fixes.',
  canonical: 'https://rankviper.com/on-page-seo/',
}, hero('On-page SEO', 'Your site, audited the way<br><em class="text-pine-600">Google and AI read it.</em>',
  'Most SEO audits drown you in 200 meaningless warnings. Ours checks the 47 things that actually move rankings — then writes every fix in plain English, in priority order.')
+ section('The problem', 'Your site is invisible for reasons you cannot see', `
  <p>When Google or an AI crawler fetches your homepage, they don't see your design — they see markup, schema, headers, and response codes. A single wrong canonical tag, missing Organization schema, or a robots.txt line written five years ago can quietly suppress everything you publish.</p>
  <p>These aren't exotic edge cases. In the audits we run, most small-business sites fail at least 8 of 47 checks — usually the ones that matter most: title and meta quality, structured data, heading structure, indexability, internal linking, and AI-crawler access.</p>`)
+ section('What we check', '47 weighted checks in five groups', `
  <p><b class="text-ink-900">Indexability & technical</b> — status codes, redirect chains, canonical correctness, robots directives, sitemap presence and validity, x-robots-tag headers, hreflang where present.</p>
  <p><b class="text-ink-900">Content & presentation</b> — title and meta description quality measured in pixels the way Google truncates them, H1/H2 structure, image alt coverage, thin-content detection, keyword cannibalization signals.</p>
  <p><b class="text-ink-900">Structured data</b> — JSON-LD presence and validity, Organization/LocalBusiness entity markup, rich-result eligibility for your page types.</p>
  <p><b class="text-ink-900">AI readiness (2026 signals)</b> — can OAI-SearchBot, PerplexityBot and other AI crawlers read your pages, is llms.txt present, does your content carry the answer-first structure AI engines quote, entity sameAs consistency.</p>
  <p><b class="text-ink-900">Authority & presence</b> — domain age signals, mention footprint, social profile corroboration.</p>`, true)
+ section('The fix kit', 'Not a PDF of warnings — a plan you execute', `
  <p>Every finding comes with the exact fix in plain English: what to change, where, and why it matters. Issues are ordered by impact so the first hour of work produces the biggest movement. For WordPress sites, most fixes are copy-paste. For anything else, your developer gets unambiguous instructions.</p>
  <p>After you apply fixes, we re-verify each one on the live page — the dashboard tracks your progress to 100%, so nothing is "fixed" until the crawler agrees.</p>`)
+ section('Pricing', 'Start free, fix when ready', `
  <p>The scan itself is free — you see the score and the top issues immediately. The full report, prioritized fix plan, and fix-verification tracking are a one-time <b class="text-ink-900">$99.99</b>. If you want the citations layer too, the combined package covers both for <b class="text-ink-900">$199.99</b> — the whole service at one price.</p>`, true)
+ cta('Get your free score in 30 seconds', 'Enter your URL on the homepage — the scan runs live, no signup.')));

/* ───────────── OFF-PAGE SEO ───────────── */
write('off-page-seo', assemble({
  title: 'Directory Submissions & Citations — Verified, Manual, Proven | RankViper',
  desc: 'Manual + verified submissions to ~150 hand-probed directories within 7 days. Screenshot proof and live listing links on your private dashboard. No spam networks, no paid placements.',
  canonical: 'https://rankviper.com/off-page-seo/',
}, hero('Off-page SEO', 'Citations that actually exist.<br><em class="text-pine-600">Proven with screenshots.</em>',
  'The directory-submission industry sells spreadsheet rows. We sell verified live listings — each one photographed mid-submission, rechecked every 4 hours, with the live URL on your dashboard.')
+ section('Why citations matter more in 2026', 'The web has to know you before Google or AI can trust you', `
  <p>A new site has no reputation — not because it's bad, but because nothing references it. Google reads citations as votes of existence; AI answer engines read them as corroboration. When ChatGPT or Perplexity decides whether to name your business, consistent presence across trusted directories is one of the strongest signals available.</p>
  <p>The catch: most directories are dead, parked, paywalled, or worthless. Submitting to 500 of those is worse than submitting to 50 real ones — it patterns as spam. Our catalog is different because it's continuously probed: every directory in it has accepted a real submission from us and produced a verifiable live listing.</p>`)
+ section('What you get', 'Verified submissions, not promises', `
  <p><b class="text-ink-900">~150 verified directories</b> — hand-probed catalog across US, UK, Canada, Australia, India and Germany packs, plus 91 global directories any site can join. Dead and paywalled sites are pruned continuously.</p>
  <p><b class="text-ink-900">Manual + verified delivery within 7 days</b> — paced batches, signups completed, forms filled, CAPTCHAs solved, confirmation emails clicked. Tier-1 platforms (Google Business, Yelp, Bing Places, Apple, Wikidata) are claimed by hand on concierge plans.</p>
  <p><b class="text-ink-900">Unique copy per directory</b> — 150 identical descriptions is how filters catch bulk submitters. Every directory gets its own written title and description, readable on your dashboard.</p>
  <p><b class="text-ink-900">Screenshot proof</b> — every submission is photographed mid-process. You see the filled form, the confirmation, and the live link when it publishes.</p>`, true)
+ section('After the run', 'Listings decay — we watch them', `
  <p>Directories remove listings, change URLs, or go offline. Your monitoring window (14–90 days by plan) rechecks every listing every 4 hours and flags drops immediately — status only says "live" when the link is actually published right now.</p>
  <p>On day 30 we re-probe what AI assistants answer about you and compare against the day-0 baseline: named or not named, before versus after. That's the measurable outcome of citation work — not a vanity metric.</p>`)
+ section('What we never do', 'The lines we do not cross', `
  <p>No paid placements disguised as organic listings. No link exchanges or reciprocal schemes — Google's spam policy explicitly names them, and competitors who run them put your domain at risk. No invented reviews. No inflated counts padded with dead directories.</p>`, true)
+ cta('Free preview: see exactly which directories fit your site', 'Enter your URL on the homepage — we match the catalog live before you pay anything.')));

/* ───────────── CONTENT AUTOPILOT ───────────── */
write('content-autopilot', assemble({
  title: 'Content Autopilot — Answer-First Articles That Rank and Get Cited | RankViper',
  desc: 'Researched, answer-first articles published to your site on autopilot — built to rank in Google and be cited by ChatGPT, Perplexity and Gemini. $69/mo, cancel anytime.',
  canonical: 'https://rankviper.com/content-autopilot/',
}, hero('Content autopilot', 'Articles that rank in Google<br><em class="text-pine-600">and get quoted by AI.</em>',
  'The format AI engines cite is specific: direct answer first, depth after, real citations, FAQ with schema. Every article we publish to your site is built in exactly that format — researched against live top-ranking pages, not invented.')
+ section('How it works', 'From keyword research to published article, hands-free', `
  <p><b class="text-ink-900">1. Research</b> — we analyze your niche and find 30 long-tail keywords you can realistically rank for: question-style, low-to-medium competition, mixed informational and commercial intent.</p>
  <p><b class="text-ink-900">2. Briefing against what ranks</b> — before writing, each article reads the current top-ranking pages for its keyword. What do they cover, what do searchers ask, which facts carry citations. The article must match or beat what already wins.</p>
  <p><b class="text-ink-900">3. Answer-first writing</b> — the opening 1-2 sentences answer the question directly and self-contained. This exact passage is what AI assistants lift when they cite you. Depth, examples, numbers, and a real FAQ follow — 1,400–2,200 words, non-commodity content.</p>
  <p><b class="text-ink-900">4. Automatic publishing</b> — WordPress sites publish on schedule via application password; anything else works by webhook. Or review every article as a draft before it goes live — your call. Article + FAQPage schema is injected automatically, and IndexNow pings Bing the moment a post goes live.</p>`, true)
+ section('Why answer-first wins in 2026', 'AI engines lift passages, not pages', `
  <p>Measured across hundreds of queries, pages cited by AI assistants are roughly twice as likely to contain a clear, direct answer passage near the top. Google's AI Overviews, ChatGPT's search answers, and Perplexity all work the same way: retrieve candidate pages, extract the passage that answers the question, cite the source.</p>
  <p>Generic AI content fails this test — it's commodity text any model could write without reading your page. Our pipeline is built around the opposite: real research, real citations, specific numbers and steps, and one section that naturally references your business where genuinely relevant.</p>`)
+ section('What happens over time', 'Content compounds — we maintain it', `
  <p>Articles aging past 90 days get rewritten in place with fresh research — same URL, keeping whatever rankings they earned. Weekly, we probe what ChatGPT, Perplexity and Gemini actually answer about your brand and graph the trend, so you watch citations grow instead of hoping.</p>
  <p>Site Guard watches your pages continuously: titles that decay, schema that breaks, links that die — scored weekly with plain-English fixes.</p>`, true)
+ section('Pricing', '$69/mo — cancel anytime', `
  <p>20-30 articles per month, the monitoring, the refresh engine, and the AI visibility tracking — all included. Compare: RankYak charges $99/mo for content alone, and their site-health monitoring is another $99 on top. Citations aren't part of their product at all.</p>
  <p>Need the big platforms maintained by hand too? Autopilot + Concierge at $149/mo adds humans keeping your Google Business Profile, Yelp and Bing Places optimized.</p>`)
+ cta('Connect your site, articles start this week', 'WordPress connects in two minutes — or use webhooks for anything else.', 'Start autopilot', '/pricing/')));

/* ───────────── PROCESS ───────────── */
write('process', assemble({
  title: 'How RankViper Works — The Process, Step by Step | RankViper',
  desc: 'Exactly what happens after you order: the audit, the citation run with screenshot proof, the monitoring window, and the day-30 AI citation measurement.',
  canonical: 'https://rankviper.com/process/',
}, hero('The process', 'Exactly what happens<br><em class="text-pine-600">after you order.</em>',
  'No black box. This is the real sequence every order follows — with the timelines you can actually expect.')
+ section('Step 0 — before you pay', 'The free scan and preview', `
  <p>Enter your URL on the homepage. We crawl your site live, score its on-page health, and match it against the verified directory catalog — you see exactly which directories fit before paying anything. If your site is missing information directories require (a phone number, founding year, team size), we ask for it before checkout, not after — so your order never stalls waiting for details.</p>`)
+ section('Day 0 — the baseline', 'Measured, not guessed', `
  <p>The moment your order starts, two baselines are recorded: the full on-page audit of your site, and an AI citation snapshot — we ask ChatGPT, Perplexity and Gemini the questions your buyers ask and record whether any of them name you. Improvement is measured against this, not asserted.</p>`)
+ section('Days 1–7 — the run', 'Paced, verified submissions', `
  <p>Submissions go out in paced batches over 7 days — natural pacing matters because burst patterns are how directories filter bulk submitters. Signups get completed, forms filled with unique copy per directory, CAPTCHAs solved, confirmation emails clicked automatically. On concierge plans, the tier-1 platforms (Google Business, Yelp, Bing Places, Apple Business Connect, Wikidata) are claimed by hand — those platforms are designed to resist automation, and that is exactly why they carry the most weight.</p>
  <p>Every submission is photographed mid-process. Proof lands on your dashboard as each directory completes — you watch the run happen live.</p>`, true)
+ section('Weeks 1–2 — approvals', 'Directories publish on their schedule', `
  <p>Some directories publish instantly, most review within days, a few take weeks. As each link goes live we verify it on the actual page — status only flips to "live" when your link is really there — and ping search indexes so it gets discovered faster.</p>`)
+ section('Weeks 2–4 — the measurement', 'The day-30 comparison', `
  <p>Thirty days after baseline, we ask the same buyer questions to the same AI engines and compare: named versus not named, before versus after. Alongside, your monitoring window keeps rechecking every listing every 4 hours — drops get flagged immediately, not discovered months later.</p>`, true)
+ section('If you run content autopilot', 'The compounding layer', `
  <p>Citations make AI trust your brand; content gives it something to cite. Autopilot customers get researched answer-first articles published on schedule, aging articles refreshed in place, and weekly AI visibility tracking. The two layers reinforce each other — that is the compounding most one-shot services never deliver.</p>`)
+ cta('Start with the free scan', 'See your score and matched directories before paying anything.')));

/* ───────────── PRICING ───────────── */
write('pricing', assemble({
  title: 'Pricing — Directory Citations from $39, Content Autopilot $69/mo | RankViper',
  desc: 'One-time citation packages from $39, content autopilot at $69/mo, or everything in one $799/year payment. Every plan includes screenshot proof and the live dashboard.',
  canonical: 'https://rankviper.com/pricing/',
}, hero('Pricing', 'Simple prices.<br><em class="text-pine-600">Proof included in all of them.</em>',
  'One-time citation packages, monthly content autopilot, or the whole stack in one payment. Every tier includes the live dashboard and screenshot proof — those are not add-ons.')
+ `<section class="pb-6"><div class="max-w-6xl mx-auto px-5">
    <div class="card p-6 text-center max-w-3xl mx-auto">
      <p class="text-ink-500 text-[15px] leading-relaxed">The interactive pricing table with live checkout is on the homepage — scan your site free first, then pick the plan that fits.</p>
      <a class="btn px-7 py-3 text-sm mt-4" href="/#pricing">See plans &amp; start</a>
    </div>
  </div></section>`
+ section('One-time citation packages', 'Pay once, listings forever', `
  <p><b class="text-ink-900">Free taste — $0:</b> 5 real verified submissions with real proof. See the product before paying.</p>
  <p><b class="text-ink-900">Starter — $39:</b> 50 verified directories, highest-value first, 14-day live-link rechecks.</p>
  <p><b class="text-ink-900">Growth — $79:</b> every verified directory that fits (~150), country pack included, 30-day monitoring, day-0 vs day-30 AI citation report, review-link pack.</p>
  <p><b class="text-ink-900">Pro — $129:</b> Growth plus humans claiming the tier-1 platforms by hand — Google Business, Yelp, Bing Places, Wikidata — and 90-day monitoring.</p>
  <p><b class="text-ink-900">Volume — $149:</b> everything in Growth plus the honestly-labeled bonus pool beyond the verified list — agency and reseller friendly.</p>`, true)
+ section('The fix packages', 'On-page, off-page, or both', `
  <p><b class="text-ink-900">On-page Fix Kit — $99.99:</b> the full 47-check audit report, prioritized fix plan, step-by-step instructions, verification after you apply fixes.</p>
  <p><b class="text-ink-900">Off-page High-Authority — $149.99:</b> only the highest-authority verified directories, unique copy per listing, 45-day monitoring.</p>
  <p><b class="text-ink-900">Go For Both — $199.99:</b> the entire service — full audit fixes plus the citation run — at one combined price.</p>`)
+ section('Monthly — the compounding layer', 'Content autopilot', `
  <p><b class="text-ink-900">Content Autopilot — $69/mo:</b> 20-30 researched answer-first articles published to your site, weekly AI visibility tracking, content refresh, Site Guard. Cancel anytime.</p>
  <p><b class="text-ink-900">Autopilot + Concierge — $149/mo:</b> adds humans maintaining your Google Business, Yelp and Bing Places plus monthly optimization of your top pages.</p>
  <p><b class="text-ink-900">Monitor — $14.99/mo:</b> keep what you earned — monthly re-audit, dropped-listing alerts, monthly AI citation check.</p>`, true)
+ section('One payment for everything', 'The yearly bundle — $799', `
  <p>Growth citations with tier-1 concierge claiming, plus 12 months of Content Autopilot: a $957 combined value for $799. The complete 2026 visibility stack on one invoice — listings once, content compounding all year.</p>`)
+ cta('Scan first, decide after', 'The free scan shows your audit score and matched directories before any payment.')));

console.log('service pages done');
