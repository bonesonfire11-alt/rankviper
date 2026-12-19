// scripts/build-lp.mjs — paid-traffic landing pages under /lp/.
// Conversion pages, not content pages: stripped nav (no exit links), one
// offer each, noindex'd, forms post straight into the order→checkout funnel.
// Structure per page: pain hero → mechanism → proof → offer → guarantee → FAQ.
import { writeFileSync, mkdirSync } from 'fs';
import { head, LOGO } from './lib/shell.mjs';

const today = new Date().toISOString().slice(0, 10);

// minimal chrome — ads landing pages shed navigation so the only way forward
// is the CTA. Slim footer keeps just the legally-needed links.
function lp({ title, desc, slug, hero, body }) {
  const html = head({
    title, desc, canonical: `https://rankviper.com/lp/${slug}/`,
    extraHead: '<meta name="robots" content="noindex,nofollow">',
  }) + `
<header class="sticky top-0 z-50 bg-paper/90 backdrop-blur border-b hairline">
  <nav class="max-w-6xl mx-auto flex items-center justify-between px-5 h-[64px]">
    <a href="/" class="flex items-center gap-2.5">${LOGO}
      <span class="font-display text-xl tracking-tight">Rank<em class="text-pine-600">Viper</em></span></a>
    <a href="#offer" class="btn px-5 py-2 text-sm">Get started</a>
  </nav>
</header>
${hero}
${body}
<section class="py-14 bg-pine-50/50 border-t hairline">
  <div class="max-w-3xl mx-auto px-5 text-center">
    <div class="font-display text-2xl md:text-3xl tracking-tight">60-day verified-listing guarantee</div>
    <p class="mt-3 text-ink-500 text-[15px] leading-relaxed">Every plan carries a published verified-listing target. If your run lands short within 60 days, we keep submitting at our cost — or refund the difference. The terms are on the public <a href="/refund/" class="text-pine-700 underline">refund page</a>, not buried in fine print.</p>
  </div>
</section>
<footer class="border-t hairline py-8">
  <div class="max-w-6xl mx-auto px-5 flex flex-wrap items-center justify-between gap-4 text-[12px] text-ink-400">
    <span>© ${new Date().getFullYear()} RankViper</span>
    <span class="flex gap-5"><a href="/privacy/" class="hover:text-paper-700">Privacy</a><a href="/terms/" class="hover:text-paper-700">Terms</a><a href="/refund/" class="hover:text-paper-700">Refunds</a><a href="/contact/" class="hover:text-paper-700">Contact</a></span>
  </div>
</footer>
<script>
// shared lead form → order → checkout. source carries the lp slug + utm_source
// so ops can see exactly which ad produced the order.
function lpSrc(){const u=new URLSearchParams(location.search);return 'lp-${slug}'+(u.get('utm_source')?'/'+u.get('utm_source'):'');}
async function lpGo(sku){sku=sku||window._lpSku||'growth';
  const url=(document.getElementById('lpUrl')?.value||'').trim();
  const email=(document.getElementById('lpEmail')?.value||'').trim();
  if(!url){document.getElementById('lpUrl')?.focus();return;}
  if(!email||!email.includes('@')){document.getElementById('lpEmail')?.focus();return;}
  const btn=document.getElementById('lpBtn');btn.disabled=true;btn.textContent='one moment…';
  const r=await fetch('/api/orders',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({url,email,sku,source:lpSrc()})}).then(r=>r.json()).catch(()=>null);
  if(r?.checkoutUrl)location.href=r.checkoutUrl;
  else if(r?.dashboard)location.href=r.dashboard;
  else{btn.disabled=false;btn.textContent='try again →';}
}
</script>
<script>try{navigator.sendBeacon('/api/pv',new Blob([JSON.stringify({p:location.pathname,r:document.referrer||''})],{type:'application/json'}))}catch(e){}</script>`;
  mkdirSync(`web/lp/${slug}`, { recursive: true });
  writeFileSync(`web/lp/${slug}/index.html`, html);
  console.log(`built /lp/${slug}/`);
}

// shared blocks ──────────────────────────────────────────────────────────────
const statsBar = `
<div class="mt-8 flex flex-wrap justify-center gap-x-10 gap-y-3 text-[13px] text-ink-500" id="lpStats">
  <span><b class="text-ink-900 font-display">438</b> verified directories</span>
  <span><b class="text-ink-900 font-display">370+</b> proof screenshots</span>
  <span>real accounts · real listings · <b class="text-pine-700">screenshot proof on every one</b></span>
</div>
<script>fetch('/api/public/stats').then(r=>r.json()).then(s=>{if(s.verified)document.getElementById('lpStats').innerHTML='<span><b class="text-ink-900 font-display">'+s.directories+'</b> verified directories</span><span><b class="text-ink-900 font-display">'+s.verified+'</b> listings verified live</span><span><b class="text-ink-900 font-display">'+s.screenshots+'</b> proof screenshots captured</span>'}).catch(()=>{})</script>`;

const steps = (a, b, c) => `
<section class="py-14"><div class="max-w-4xl mx-auto px-5">
  <div class="grid md:grid-cols-3 gap-6">${[a, b, c].map(([n, t, d]) => `
    <div><div class="num">${n}</div><div class="mt-3 font-semibold text-[15px]">${t}</div><div class="mt-1.5 text-[13.5px] text-ink-500 leading-relaxed">${d}</div></div>`).join('')}
  </div></div></section>`;

const faq = items => `
<section class="py-14"><div class="max-w-3xl mx-auto px-5">
  <h2 class="font-display text-2xl md:text-3xl tracking-tight text-center">Questions, answered straight</h2>
  <div class="mt-8 space-y-3">${items.map(([q2, a]) => `
    <details class="card p-4"><summary class="font-semibold text-[14.5px] flex items-center justify-between cursor-pointer">${q2}<span class="fp text-pine-600 text-lg">+</span></summary><p class="mt-2.5 text-[13.5px] text-ink-500 leading-relaxed">${a}</p></details>`).join('')}
  </div></div></section>`;

const leadForm = (btn, sub = 'No subscription. No card required for the free run.', sku = 'growth') => `
<div class="card p-6 max-w-md mx-auto mt-8">
  <input id="lpUrl" type="url" required placeholder="https://yourwebsite.com" class="tin">
  <input id="lpEmail" type="email" required placeholder="you@company.com" class="tin mt-3">
  <button id="lpBtn" onclick="lpGo('${sku}')" class="btn w-full mt-4 py-3.5 text-[15px]">${btn}</button>
  <div class="mt-2.5 text-center text-[11px] text-ink-400">${sub}</div>
</div>`;

// ── 1. AI SEO — broadest Google-Ads intent ("AI SEO", "chatgpt optimization") ──
lp({
  slug: 'ai-seo',
  title: 'Get Your Business Named by ChatGPT — AI SEO Done For You | RankViper',
  desc: 'Your customers ask AI engines who to buy from. RankViper makes sure the answer is you — verified directory citations, on-page fixes, and AI answer tracking, all done for you.',
  hero: `
<section class="py-16 md:py-24 bg-gradient-to-b from-pine-50/60 to-paper">
  <div class="max-w-3xl mx-auto px-5 text-center">
    <div class="label justify-center">AI visibility service</div>
    <h1 class="mt-5 font-display text-4xl md:text-[52px] font-medium tracking-tight leading-[1.06]">When customers ask ChatGPT who to buy from —<br><em class="text-pine-600">does it name you?</em></h1>
    <p class="mt-5 text-ink-500 text-[16px] leading-relaxed max-w-xl mx-auto">Ask ChatGPT, Perplexity or Gemini for the best in your category right now. If a competitor appears and you don't, that's the new lost sale — and it compounds daily. We fix the source: the citations, entity signals and content AI engines actually corroborate from.</p>
    ${leadForm('Get started — $97.99 once', 'Growth plan · 150 directories · guaranteed 40 verified live listings')}
  </div>${statsBar}
</section>`,
  body: `
<section class="py-14"><div class="max-w-4xl mx-auto px-5">
  <h2 class="font-display text-2xl md:text-3xl tracking-tight text-center">What AI engines check before they recommend you</h2>
  <div class="mt-8 grid sm:grid-cols-2 gap-4">
    ${[
      ['Consistent citations', 'ChatGPT and Perplexity corroborate businesses across directories, review platforms and registries before naming them. Sparse or inconsistent listings = invisible.'],
      ['Entity clarity', 'Schema, a clean knowledge-graph footprint, and a Wikidata presence tell engines exactly who you are. We build it.'],
      ['Answer-shaped content', 'Pages structured to be quoted — direct answers, FAQ schema, cited sources — get pulled into AI answers far more than marketing copy.'],
      ['Proof, not promises', 'Every submission gets a screenshot. Every citation check stores the engine\'s actual answer. You watch AI engines learn you, week by week.'],
    ].map(([t, d]) => `<div class="card p-5"><div class="font-semibold text-[15px]">${t}</div><div class="mt-1.5 text-[13.5px] text-ink-500 leading-relaxed">${d}</div></div>`).join('')}
  </div></div></section>
${steps(
  ['1', 'You run a free scan', '47-point audit across technical SEO and AI-readiness. You see exactly what engines see today — score, gaps, the fix list.'],
  ['2', 'We do the work', 'Verified submissions to the real 438-directory catalog, on-page fixes applied for you, tier-1 platforms claimed by humans on concierge plans.'],
  ['3', 'You watch it work', 'Live dashboard, screenshot proof per listing, and an AI citation check at day 0 and day 30 so you see the delta, not a promise.'])}
<section class="py-14" id="offer"><div class="max-w-3xl mx-auto px-5 text-center">
  <h2 class="font-display text-2xl md:text-3xl tracking-tight">The whole job, one payment</h2>
  <p class="mt-3 text-ink-500 text-[15px]">No subscription required. Listings you own permanently, accounts you can export, a guarantee in writing.</p>
  ${leadForm('Start my run — $97.99', 'Growth · every verified directory that fits · 40 verified guaranteed · 30-day monitoring')}
  <div class="mt-4 text-[12px] text-ink-400">Or start smaller — <a href="/pricing/" class="text-pine-700 underline">see all plans from $47.99</a></div>
</div></section>
${faq([
  ['Is this legit SEO or a link scheme?', 'Real business listings on real directories — the same platforms AI engines corroborate from (Bing Places, Yelp-tier platforms, niche catalogs). Each submission is a genuine account with unique copy, and every accepted listing is photographed for your dashboard. No PBNs, no link farms.'],
  ['How fast do I see results?', 'Submissions land over 3–7 days and verify as directories review them. The AI citation check runs day 0 and day 30 so you see the measured change — typical movement shows inside the first month.'],
  ['What if listings get rejected or dropped?', 'Rejections are normal and handled — we resubmit or substitute directories until your guarantee count lands. Live links recheck weekly during your monitoring window and drops trigger alerts.'],
  ['Do you need access to my site?', 'Only for the on-page fix kit — and then just a WordPress/Shopify login you can revoke after. Directory work needs nothing but your business details.'],
  ['Why is it so much cheaper than agencies?', 'Submissions are semi-automated with human verification — you pay for the outcome, not retainer hours. BrightLocal charges ~$3.20/citation; Growth works out near $0.96.'],
])}`,
});

// ── 2. Directory submissions — buying-intent keywords ──────────────────────────
lp({
  slug: 'directory-submissions',
  title: 'Directory Submissions, Done For You — Verified With Screenshots | RankViper',
  desc: 'Hand-verified submissions to 150 real directories. Unique copy per listing, account emails you own, screenshot proof on every accepted listing. Guaranteed counts in writing.',
  hero: `
<section class="py-16 md:py-24 bg-gradient-to-b from-pine-50/60 to-paper">
  <div class="max-w-3xl mx-auto px-5 text-center">
    <div class="label justify-center">Citation building service</div>
    <h1 class="mt-5 font-display text-4xl md:text-[52px] font-medium tracking-tight leading-[1.06]">150 real directories.<br><em class="text-pine-600">Submitted, verified, photographed.</em></h1>
    <p class="mt-5 text-ink-500 text-[16px] leading-relaxed max-w-xl mx-auto">Not a spreadsheet of "submitted" links you can't check — real accounts on real directories, unique copy per listing, and a screenshot of every accepted placement on your live dashboard.</p>
    ${leadForm('Start my submission run — $97.99', 'Growth · ~150 directories · 40 verified live in 60 days — guaranteed')}
  </div>${statsBar}
</section>`,
  body: `
<section class="py-14"><div class="max-w-4xl mx-auto px-5">
  <h2 class="font-display text-2xl md:text-3xl tracking-tight text-center">What a run actually includes</h2>
  <div class="mt-8 grid sm:grid-cols-2 gap-4">
    ${[
      ['The real catalog, not a padded list', '438 platforms we probed for a live submission path before listing them. Competitors quote 1,200 directories by counting dead sites and spam networks — we publish our list publicly.'],
      ['Unique copy per listing', 'Every directory gets its own description written from your business kit — no copy-paste spam flagging, no duplicate-content footprint.'],
      ['Accounts you actually own', 'Each submission creates a real account under a dedicated email — exportable in a CSV with logins. You own every listing; nothing is rented back to you.'],
      ['Verified means verified', 'A listing counts when the profile page is live and reachable — we recheck weekly during monitoring and photograph the proof. "Submitted" is not a deliverable; "live" is.'],
    ].map(([t, d]) => `<div class="card p-5"><div class="font-semibold text-[15px]">${t}</div><div class="mt-1.5 text-[13.5px] text-ink-500 leading-relaxed">${d}</div></div>`).join('')}
  </div></div></section>
${steps(
  ['1', 'Tell us your site', 'We scrape it once, assemble your business kit (name, NAP, descriptions, categories) and flag anything directories will ask for before the run.'],
  ['2', 'We submit + verify', 'Paced submissions across your matched directories — signups completed, CAPTCHAs solved, confirmation emails clicked, proof photographed.'],
  ['3', 'You check the proof', 'Live dashboard: every directory, its status, its account email, its screenshot. CSV export anytime — the "report with logins" agencies charge extra for.'])}
<section class="py-14" id="offer"><div class="max-w-3xl mx-auto px-5 text-center">
  <h2 class="font-display text-2xl md:text-3xl tracking-tight">Pick your run</h2>
  <div class="mt-6 grid sm:grid-cols-2 gap-4 max-w-2xl mx-auto text-left">
    <div class="card p-5"><div class="font-semibold">Starter — $47.99</div><div class="text-[13px] text-ink-500 mt-1">up to 50 directories · guaranteed 15 verified</div>
      <button onclick="window._lpSku='starter';document.getElementById('lpBtn').textContent='Start Starter — $47.99';document.getElementById('lpUrl').focus()" class="mt-3 btn-ghost w-full py-2.5 text-sm">Select Starter</button></div>
    <div class="card p-5 !border-pine-500"><div class="flex items-center justify-between"><div class="font-semibold">Growth — $97.99</div><span class="pill bg-pine-100 text-pine-700">most chosen</span></div><div class="text-[13px] text-ink-500 mt-1">~150 directories · guaranteed 40 verified · monitoring</div>
      <button onclick="window._lpSku='growth';document.getElementById('lpBtn').textContent='Start Growth — $97.99';document.getElementById('lpUrl').focus()" class="mt-3 btn w-full py-2.5 text-sm">Select Growth</button></div>
  </div>
  ${leadForm('Start Growth — $97.99', 'Secure Stripe checkout · instant dashboard · work starts same day')}
</div></section>
${faq([
  ['Are these safe for SEO?', 'Yes — real business profiles on real directories. Google devalued junk directory links a decade ago; we don\'t touch those. What remains (maps, registries, review platforms, niche catalogs) is what AI engines corroborate from and what local search still counts.'],
  ['Do I keep the listings if I never come back?', 'Every listing is yours permanently — the accounts live under dedicated emails we hand you in the CSV export. Nothing is held hostage, nothing expires.'],
  ['What does "verified live" actually mean?', 'The profile page exists and responds publicly — we recheck it during monitoring. Rejected, pending or parked listings don\'t count toward your guarantee.'],
  ['How is this different from Fiverr submissions?', 'Fiverr gigs paste one description into spun-up directories and send a screenshot collage. Ours writes unique copy per directory, uses a curated catalog we publish openly, and gives you the account logins — plus a written verified-count guarantee.'],
  ['Can I see the directories first?', 'Yes — the full catalog is public at rankviper.com/directories/, tiered and linked. Judge it before you pay.'],
])}`,
});

// ── 3. Free listings — social/retargeting top-funnel ────────────────────────────
lp({
  slug: 'free-listings',
  title: '5 Real Business Listings, Free — With Screenshot Proof | RankViper',
  desc: 'We’ll submit your business to 5 real directories free — real accounts, unique copy, screenshot proof on a live dashboard. No card needed.',
  hero: `
<section class="py-16 md:py-24 bg-gradient-to-b from-pine-50/60 to-paper">
  <div class="max-w-3xl mx-auto px-5 text-center">
    <div class="label justify-center">Free — no card required</div>
    <h1 class="mt-5 font-display text-4xl md:text-[52px] font-medium tracking-tight leading-[1.06]">5 real listings for your business.<br><em class="text-pine-600">Free. Photographed. Yours.</em></h1>
    <p class="mt-5 text-ink-500 text-[16px] leading-relaxed max-w-xl mx-auto">We\'ll submit your business to 5 real directories — actual accounts, unique copy, confirmation emails clicked — and photograph every accepted listing on your private dashboard. See the product work before you ever pay.</p>
    ${leadForm('Claim my 5 free listings', 'Free forever · no card · the accounts belong to you', 'free')}
  </div>${statsBar}
</section>`,
  body: `
<section class="py-14"><div class="max-w-4xl mx-auto px-5 text-center">
  <h2 class="font-display text-2xl md:text-3xl tracking-tight">Why would we do this free?</h2>
  <p class="mt-4 text-ink-500 text-[15px] leading-relaxed max-w-2xl mx-auto">Because nobody believes "verified submissions with screenshot proof" until they see their own. Five listings is the honest demo — the same run, same dashboard, same proof as paid plans, just shorter. Most people who see it working upgrade.</p></div></section>
${steps(
  ['1', 'Enter your site + email', 'We build your listing kit from your site — name, description, categories — and queue the run immediately.'],
  ['2', 'Watch submissions land', 'Your dashboard shows each directory in real time — submitted, verified, screenshot. Email confirmations handled automatically.'],
  ['3', 'Keep everything', 'The accounts, the listings, the dashboard — all yours permanently. If you want the other ~145 directories, plans start at $47.99.'])}
<section class="py-14" id="offer"><div class="max-w-3xl mx-auto px-5 text-center">
  <h2 class="font-display text-2xl md:text-3xl tracking-tight">Ready when you are</h2>
  ${leadForm('Claim my 5 free listings', 'No card · no subscription · listings stay yours', 'free')}
</div></section>
${faq([
  ['What\'s the catch?', 'There isn\'t one — it\'s the demo. Five real submissions on the same pipeline paid plans use. If it impresses you, plans start at $47.99. If not, you keep the listings and the logins.'],
  ['Do the listings expire?', 'No. They\'re real accounts on real directories under emails you can recover — permanent, like anything we do for money.'],
  ['Is my email safe?', 'It gets you your dashboard link and a short results sequence — nothing else, nothing sold. One click deletes your data.'],
  ['Which directories do I get?', 'The highest-fit five from our vetted catalog for your business type — real platforms with live submission paths, not padding.'],
])}`,
});

// ── 4. Agency — white-label for SEO shops ─────────────────────────────────────
lp({
  slug: 'agency',
  title: 'White-Label Directory Submissions + AI Visibility — For Agencies | RankViper',
  desc: 'Resell verified citation runs and AI visibility tracking under your agency\\u2019s brand. Neutral-branded client dashboards, scheduled client reports, portfolio view, screenshot proof your clients will love.',
  hero: `
<section class="py-16 md:py-24 bg-gradient-to-b from-pine-50/60 to-paper">
  <div class="max-w-3xl mx-auto px-5 text-center">
    <div class="label justify-center">For agencies & consultants</div>
    <h1 class="mt-5 font-display text-4xl md:text-[52px] font-medium tracking-tight leading-[1.06]">Sell citation runs under<br><em class="text-pine-600">your brand, not ours.</em></h1>
    <p class="mt-5 text-ink-500 text-[16px] leading-relaxed max-w-xl mx-auto">Your clients get a clean, unbranded dashboard with live progress, screenshot proof and scheduled email reports — while we do the submissions, verifications and monitoring invisibly. You set your own prices.</p>
    ${leadForm('Start reselling — $297/mo', 'Agency seat · white-label everything · portfolio view', 'agency')}
  </div>${statsBar}
</section>`,
  body: `
<section class="py-14"><div class="max-w-4xl mx-auto px-5">
  <h2 class="font-display text-2xl md:text-3xl tracking-tight text-center">What your clients see vs what we do</h2>
  <div class="mt-8 grid sm:grid-cols-2 gap-4">
    ${[
      ['Zero RankViper branding', 'Every client dashboard ships neutral — "SEO Performance Report", no logos, no links back to us. Forward the dashboard URL and it looks like your own platform.'],
      ['Reports that sell retention', 'Per-order PDF reports and scheduled client emails — progress counts, live links, AI citation scores — sent straight to your client, branded neutrally.'],
      ['Proof that closes renewals', 'Every accepted listing carries a screenshot and an account email. When a client asks "what did I pay for", the CSV export answers in one file.'],
      ['Portfolio view', 'All client orders under one list — status, live counts, links to each dashboard. No spreadsheet tracking.'],
    ].map(([t, d]) => `<div class="card p-5"><div class="font-semibold text-[15px]">${t}</div><div class="mt-1.5 text-[13.5px] text-ink-500 leading-relaxed">${d}</div></div>`).join('')}
  </div></div></section>
${steps(
  ['1', 'Take the Agency seat', '$297/mo (or $2,970/yr) — unlocks white-label on every order you run and the portfolio view.'],
  ['2', 'Order runs per client', 'Buy any plan per client at our public prices — you set your own markup. All dashboards go neutral automatically.'],
  ['3', 'Forward + bill', 'Send the dashboard link or schedule the branded report to your client\'s inbox. You keep the relationship and the margin.'])}
<section class="py-14" id="offer"><div class="max-w-3xl mx-auto px-5 text-center">
  <h2 class="font-display text-2xl md:text-3xl tracking-tight">The margin math</h2>
  <p class="mt-3 text-ink-500 text-[15px] max-w-xl mx-auto">Charge a client $400 for a citation package that costs you $97.99, or bundle monthly visibility reports into a retainer. Two client runs a month and the seat pays for itself — everything after is margin.</p>
  ${leadForm('Start reselling — $297/mo', 'Cancel anytime · white-label activates on your first client order', 'agency')}
</div></section>
${faq([
  ['What exactly does white-label cover?', 'Client dashboards (no RankViper branding or links), PDF reports ("SEO Performance Report"), and scheduled client-facing email reports — all neutral. Your client never sees our name.'],
  ['Can I bill clients through you?', 'No — you buy client runs at public prices and bill your clients however you like. That keeps your pricing, contracts and margins entirely yours.'],
  ['How many clients can I run?', 'Unlimited orders — the portfolio view lists them all with live status. The seat covers white-labeling, not the runs themselves.'],
  ['Can I cancel anytime?', 'Yes — monthly, cancel from the billing portal. Dashboards for existing orders stay live; new orders just stop being neutral-branded.'],
])}`,
});

// sitemap + robots: LPs are noindex'd per-page; also disallow the whole /lp/
// tree in robots.txt so ads-landing variants never pollute organic results.
import { readFileSync } from 'fs';
let rb = readFileSync('web/robots.txt', 'utf8');
if (!rb.includes('/lp/')) {
  rb += '\nDisallow: /lp/\n';
  writeFileSync('web/robots.txt', rb);
  console.log('robots.txt: +/lp/');
}
