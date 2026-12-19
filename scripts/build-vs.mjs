// scripts/build-vs.mjs — /compare/ pages: honest head-to-heads targeting
// competitor brand keywords. Factual pricing + real feature differences —
// no disparagement, every claim checkable.
import { writeFileSync, mkdirSync } from 'fs';
import { page } from './lib/shell.mjs';

const VS = [
  {
    slug: 'otterly-ai', name: 'Otterly AI', lane: 'AI visibility monitoring',
    theirPrice: '€29–489/mo', ourPrice: '$17.99/mo Monitor add-on',
    theyDo: 'Solid AI-search monitoring: tracks brand mentions across ChatGPT, Perplexity, Gemini and AI Overviews with prompt research and weekly snapshots.',
    weDo: 'Monitor tracks the same three big engines with live web-retrieval probes — plus directory citation building, verified-live link checking with screenshots, and competitor benchmarking on every check.',
    rows: [
      ['Live AI answer probes (ChatGPT, Gemini, Perplexity)', true, true],
      ['Competitor benchmarking', 'on higher tiers', true],
      ['Directory submission + verification', false, true],
      ['Screenshot proof of listings', false, true],
      ['On-page fix engine', false, 'Fix Kit $87.99 one-time'],
      ['Content autopilot', false, '$77.99/mo'],
      ['Entry price', '€29/mo (monitoring only)', '$17.99/mo added to any plan'],
    ],
    verdict: 'If you only need a dashboard that watches AI answers, Otterly is a clean tool. If you need the citations, content, and fixes that actually move those answers, that work is what we do.',
  },
  {
    slug: 'peec-ai', name: 'Peec AI', lane: 'AI visibility analytics',
    theirPrice: '$95–495/mo', ourPrice: '$17.99/mo Monitor add-on',
    theyDo: 'Strong analytics platform — multi-country prompt tracking, source analysis, and polished reporting aimed at marketing teams.',
    weDo: 'The same "are AI engines naming you" answer at a small-business price — bundled with the off-page work (directory citations, verified links) that changes the answer.',
    rows: [
      ['Multi-engine AI probes', true, true],
      ['Multi-country tracking', true, false],
      ['Source/citation analysis', true, true],
      ['Does the work to improve the score', false, true],
      ['Screenshot-verified directory listings', false, true],
      ['Entry price', '$95/mo', '$17.99/mo added to any plan'],
    ],
    verdict: 'Peec is built for marketing teams tracking many markets. RankViper is built for businesses that need the work done, not just measured.',
  },
  {
    slug: 'alli-ai', name: 'Alli AI', lane: 'On-page SEO automation',
    theirPrice: '$299–599/mo', ourPrice: '$87.99 one-time Fix Kit',
    theyDo: 'JavaScript-snippet on-page automation: install their snippet, approve changes in a dashboard, and it rewrites titles/meta/content through the snippet layer.',
    weDo: 'We fix the site itself — WordPress REST API, theme files, template edits — so the fix is permanent and survives removing us. One-time fee, not a meter.',
    rows: [
      ['Automated on-page fixes', 'via JS snippet overlay', 'in the CMS/files themselves'],
      ['Fix persists if you cancel', false, true],
      ['Pricing model', '$299+/mo forever', '$87.99 once'],
      ['Schema/JSON-LD injection', true, true],
      ['Directory citations included', false, 'in bundles'],
      ['Agent handles hard fixes (FTP, templates)', false, true],
    ],
    verdict: 'Alli AI is a strong tool if you want a permanent overlay subscription. Our model is different: pay once, keep the fix, own your own site.',
  },
  {
    slug: 'listingbott', name: 'ListingBott', lane: 'Directory submissions',
    theirPrice: '$299 for 100 listings', ourPrice: '$47.99–137.99 per plan',
    theyDo: 'Managed directory submission with a DR-15+ guarantee on links placed — a clear, confident offer at a premium price.',
    weDo: 'The same managed-submission model — plus every accepted listing re-verified by a live-link check and delivered with a screenshot. If we fall short of the plan’s verified count, we keep working or refund the difference.',
    rows: [
      ['Directory submissions', 100, '50–150 per plan'],
      ['Verified-live checking', false, true],
      ['Screenshot proof per listing', false, true],
      ['Result guarantee', 'DR-15+ links', 'verified live listings or refund'],
      ['Real directory list published', false, '/directories/'],
      ['Price', '$299', 'from $47.99'],
    ],
    verdict: 'ListingBott sells certainty at a premium. We sell the same certainty — verified with screenshots you can click — for a fraction of the price.',
  },
  {
    slug: 'rankyak', name: 'RankYak', lane: 'Content autopilot',
    theirPrice: '$99/site/mo (+ Site Guard $99)', ourPrice: '$77.99/mo Autopilot',
    theyDo: 'Automated daily article generation with keyword research and publishing — a good set-and-forget content engine. Site Guard monitoring is a separate $99 add-on.',
    weDo: 'Answer-first articles researched per site, written to a quality bar with schema markup, internal links to your existing posts, published natively to WordPress/Shopify/Joomla — and Site Guard health checks are included, not an extra $99.',
    rows: [
      ['Automated article publishing', true, true],
      ['Native CMS publish (WP/Shopify/Joomla)', 'WP-focused', true],
      ['Internal linking to existing posts', 'clustering', true],
      ['Site-health monitoring', '$99/mo add-on', 'included (Site Guard)'],
      ['AI visibility tracking', false, 'Monitor add-on'],
      ['Price', '$99–198/mo', '$77.99/mo'],
    ],
    verdict: 'RankYak pioneered this category and does it well. We match the content engine, bundle the monitoring they charge extra for, and price it lower.',
  },
  {
    slug: 'submitsaas', name: 'SubmitSaaS', lane: 'Directory submissions',
    theirPrice: '$60–140 one-time, 48-hour delivery', ourPrice: '$47.99–137.99, verified live',
    theyDo: 'The cleanest incumbent in this lane: fixed packages, 48-hour turnaround, and a published directory list — the model everyone else copies.',
    weDo: 'The same done-for-you model, with the proof layer they don\'t offer: every submission screenshotted, every accepted listing re-verified by a live-link check, and a guarantee on verified results — not just submitted forms.',
    rows: [
      ['Done-for-you submissions', true, true],
      ['Published directory list', true, '/directories/'],
      ['48-hour delivery', true, 'paced over days — looks natural, not spammy'],
      ['Screenshot of every submission', false, true],
      ['Live-link re-verification', false, 'every 4 hours'],
      ['Verified-results guarantee', false, 'yes, or refund'],
      ['AI visibility tracking', false, 'Monitor add-on'],
      ['Entry price', '$60', '$47.99'],
    ],
    verdict: 'SubmitSaaS is the honest option among incumbents — but "submitted" is where their proof stops. We photograph the work, verify the listing stays live, and put a number on the guarantee.',
  },
  {
    slug: 'machined-ai', name: 'Machined AI', lane: 'AI content generation',
    theirPrice: '$19–249/mo', ourPrice: '$77.99/mo Autopilot',
    theyDo: 'Bulk article generation with keyword clustering and automatic internal linking — a strong tool if you want to operate the machine yourself.',
    weDo: 'Done-for-you, not do-it-yourself: we research, write (1500–1800 words, answer-first), add schema + internal links, publish to your CMS, ping IndexNow, then watch the pages with Site Guard and AI-visibility tracking.',
    rows: [
      ['Article generation', true, true],
      ['Internal linking', true, true],
      ['You operate the tool', 'yes — it\'s software', 'no — it\'s a service'],
      ['Schema markup on posts', 'partial', 'FAQ + Article JSON-LD every post'],
      ['Publishing to your CMS', 'WP plugin', 'WP/Shopify/Joomla/webhook'],
      ['Site-health monitoring', false, 'Site Guard included'],
      ['AI citation tracking', false, 'weekly score included'],
      ['Price', '$19–249/mo + your time', '$77.99/mo done for you'],
    ],
    verdict: 'Machined is a good tool for people who want to run a content machine. Ours is the service for people who want the output without operating anything.',
  },
  {
    slug: 'brightlocal', name: 'BrightLocal', lane: 'Citation building',
    theirPrice: '$3.20/citation pay-as-you-go (~$160 for 50)', ourPrice: '$47.99/50 listings (~96¢ each)',
    theyDo: 'The category leader: manual submissions to 1,000+ directories, report with logins, you own every account. Genuinely good service — the benchmark.',
    weDo: 'The same done-for-you model at a fraction of the per-citation price — plus the verification layer they don\'t run: every listing re-checked for live links every 4 hours, screenshot proof of each submission, and a guarantee on verified results.',
    rows: [
      ['Manual/human-quality submissions', true, true],
      ['You get the account logins', true, 'account emails shown on dashboard'],
      ['Per-citation price', '$3.20 (bulk $2)', 'from ~96¢'],
      ['Screenshot of every submission', false, true],
      ['Listings re-verified live', 'report only', 'every 4 hours'],
      ['Verified-results guarantee', false, 'yes, or refund'],
      ['AI citation tracking', false, 'day-0 vs day-30 report'],
      ['On-page fixes', 'separate audit tools', 'Fix Kit $87.99'],
    ],
    verdict: 'BrightLocal built the honest version of this industry and we respect it. Same ownership model, similar directory quality — we\'re cheaper per verified listing and the only ones who photograph and re-verify the work.',
  },
  {
    slug: 'whitespark', name: 'Whitespark', lane: 'Citation tools + building',
    theirPrice: 'Citation Finder $33–149/mo · Listings $20–999', ourPrice: '$47.99–137.99 per plan',
    theyDo: 'The citation specialists: Local Citation Finder hunts niche/city-specific opportunities other tools miss, and their Listings Service builds + cleans them.',
    weDo: 'The same niche-matched submission work — segment and country filtering built into every order — plus NAP consistency shown on your dashboard, live-link verification, and screenshot proof.',
    rows: [
      ['Niche/local citation matching', 'Citation Finder tool', 'automatic per order'],
      ['Citation cleanup/dedup', true, 'NAP consistency card + flagged mismatches'],
      ['You buy a tool + service separately', true, 'one price, everything included'],
      ['Screenshot proof', false, true],
      ['Live-link verification', false, 'every 4 hours'],
      ['AI visibility checks', false, 'included'],
      ['Entry price', '$20/citation package', '$47.99 all-in'],
    ],
    verdict: 'Whitespark sells you a hunting tool and charges again for the building. We hunt, build, verify, and prove — one price, and the AI-visibility layer they don\'t offer.',
  },
  {
    slug: 'yext', name: 'Yext', lane: 'Listings management',
    theirPrice: '$199–999/yr per location', ourPrice: '$47.99–397 once per site',
    theyDo: 'Enterprise listings sync: push NAP updates to 200+ publishers from a Knowledge Graph, suppress duplicates, reviews + pages. Powerful — and you rent it forever.',
    weDo: 'Permanent listings, not a sync subscription: we create real directory accounts you own, verify them live with screenshots, and our Monitor watches them — a one-time cost, not an annual meter.',
    rows: [
      ['Listings you own forever', 'removed if you cancel', true],
      ['Duplicate suppression', true, 'NAP consistency + manual flagging'],
      ['Push-update sync', true, 'Monitor re-checks + alerts instead'],
      ['Publisher network', '200+ via API sync', '438 real directories, hand-submitted'],
      ['Proof of work', 'sync status', 'screenshot per submission'],
      ['Price model', '$199–999/yr forever', '$47.99–397 once'],
    ],
    verdict: 'Yext is the enterprise answer — great for 500-location franchises paying annually forever. For a real business, owning your listings outright at one price beats renting a sync layer.',
  },
  {
    slug: 'seoptimer', name: 'SEOptimer', lane: 'Audit + reporting',
    theirPrice: '$29–59/mo', ourPrice: 'free audit · fixes from $87.99 once',
    theyDo: 'The standard SMB audit tool — solid check coverage, and the industry’s best white-label PDF reports for agencies.',
    weDo: 'We match the audit depth (47 checks incl. AI-visibility probes no one else runs), generate branded PDF reports too — and unlike a reports tool, we do the fixing, the citations, and the content.',
    rows: [
      ['On-page audit', true, true],
      ['White-label PDF reports', true, true],
      ['AI visibility probing', false, true],
      ['Automated fixing', false, true],
      ['Directory submissions', false, true],
      ['Price', '$29–59/mo', 'audit free · fixes one-time'],
    ],
    verdict: 'SEOptimer shows you what’s wrong. We show you too — then fix it, cite it, and write it. Agencies: our whitelabel PDFs resell the same way.',
  },
];

const yn = v => v === true ? '<td class="yes">✓</td>' : v === false ? '<td class="no">—</td>' : `<td class="part">${v}</td>`;
const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;');

mkdirSync('web/compare', { recursive: true });
const today = new Date().toISOString().slice(0, 10);
const urls = [];

for (const c of VS) {
  const body = `
<section class="py-16">
  <div class="max-w-4xl mx-auto px-5">
    <div class="label">${c.lane} · honest comparison</div>
    <h1 class="mt-4 text-3xl md:text-[42px] font-medium tracking-tight leading-[1.08]">RankViper vs ${c.name}</h1>
    <p class="mt-3 text-sm text-ink-400">${c.theirPrice} vs ${c.ourPrice}</p>
    <div class="mt-8 grid md:grid-cols-2 gap-4">
      <div class="card p-5"><div class="label">What ${c.name} does well</div><p class="mt-3 text-sm text-ink-600 leading-relaxed">${c.theyDo}</p></div>
      <div class="card p-5" style="border-color:#0e4f38"><div class="label" style="color:#0e4f38">What RankViper does</div><p class="mt-3 text-sm text-ink-600 leading-relaxed">${c.weDo}</p></div>
    </div>
    <table class="vs-table mt-10"><thead><tr><th></th><th>${c.name}</th><th>RankViper</th></tr></thead>
    <tbody>${c.rows.map(r => `<tr><td>${r[0]}</td>${yn(r[1])}${yn(r[2])}</tr>`).join('')}</tbody></table>
    <div class="card p-6 mt-10" style="background:#f7f4ec">
      <div class="label">The honest verdict</div>
      <p class="mt-3 text-[15px] leading-relaxed">${c.verdict}</p>
    </div>
    <div class="mt-10 text-center">
      <a href="/" class="btn-primary">Check your site free →</a>
      <p class="mt-3 text-xs text-ink-400">60-second audit — the same 47 checks we'd run before you pay anything.</p>
    </div>
    <p class="mt-8 text-[11px] text-ink-300">Competitor details from public pricing pages as of ${today} — if we've misstated something, <a href="/contact/" class="underline">tell us</a> and we'll correct it.</p>
  </div>
</section>`;
  const html = page({
    title: `RankViper vs ${c.name} — honest ${c.lane} comparison`,
    desc: `${c.name} costs ${c.theirPrice}. RankViper: ${c.ourPrice}. A feature-by-feature comparison of ${c.lane} — what each does well, what we do differently.`,
    canonical: `https://rankviper.com/compare/${c.slug}/`,
    body, ctaText: 'Check my site free', ctaHref: '/',
  });
  mkdirSync(`web/compare/${c.slug}`, { recursive: true });
  writeFileSync(`web/compare/${c.slug}/index.html`, html);
  urls.push(`compare/${c.slug}/`);
  console.log(`built /compare/${c.slug}/`);
}

const indexBody = `
<section class="py-16">
  <div class="max-w-4xl mx-auto px-5">
    <div class="label">Comparisons</div>
    <h1 class="mt-4 text-3xl md:text-[42px] font-medium tracking-tight">How RankViper compares</h1>
    <p class="mt-4 text-ink-500 text-[15px] max-w-2xl">Honest head-to-heads against the tools you're evaluating. What they do well, what we do differently, real pricing — no strawmen.</p>
    <div class="mt-10 grid sm:grid-cols-2 gap-4">
      ${VS.map(c => `<a href="/compare/${c.slug}/" class="card p-5 lift !no-underline block">
        <div class="label">${c.lane}</div>
        <div class="mt-2 font-display font-bold text-lg">vs ${c.name}</div>
        <div class="mt-1 text-xs text-ink-400">${c.theirPrice} → <b class="text-pine-600">${c.ourPrice}</b></div>
      </a>`).join('')}
    </div>
  </div>
</section>`;
writeFileSync('web/compare/index.html', page({
  title: 'RankViper vs the alternatives — honest comparisons',
  desc: 'Head-to-head comparisons of RankViper vs BrightLocal, Whitespark, Yext, SubmitSaaS, ListingBott, Otterly, Peec, Alli AI, RankYak, Machined and SEOptimer — real pricing, real differences.',
  canonical: 'https://rankviper.com/compare/', body: indexBody,
  ctaText: 'Check my site free', ctaHref: '/',
}));
console.log('built /compare/ index');

// sitemap entries
import { readFileSync } from 'fs';
let sm = readFileSync('web/sitemap.xml', 'utf8');
let added = 0;
for (const u of ['compare/', ...urls]) {
  if (!sm.includes(`/${u}`)) {
    sm = sm.replace('<url><loc>https://rankviper.com/proof/</loc>',
      `<url><loc>https://rankviper.com/${u}</loc><lastmod>${today}</lastmod><priority>0.6</priority></url>\n  <url><loc>https://rankviper.com/proof/</loc>`);
    added++;
  }
}
writeFileSync('web/sitemap.xml', sm);
console.log(`sitemap: +${added} URLs`);
