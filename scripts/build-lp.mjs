// scripts/build-lp.mjs — paid-traffic landing pages under /lp/.
// Long-form sales pages: stripped nav, one offer, noindex. Structure:
// hero → problem agitation → mechanism → deliverables → comparison →
// live proof → offer stack → guarantee → FAQ → final close → P.S.
import { writeFileSync, mkdirSync, readFileSync } from 'fs';
import { head, LOGO } from './lib/shell.mjs';

// ── shared chrome ─────────────────────────────────────────────────────────────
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
<footer class="border-t hairline py-8">
  <div class="max-w-6xl mx-auto px-5 flex flex-wrap items-center justify-between gap-4 text-[12px] text-ink-400">
    <span>© ${new Date().getFullYear()} RankViper — verified directory submissions & AI visibility</span>
    <span class="flex gap-5"><a href="/privacy/" class="hover:text-ink-700">Privacy</a><a href="/terms/" class="hover:text-ink-700">Terms</a><a href="/refund/" class="hover:text-ink-700">Refunds</a><a href="/contact/" class="hover:text-ink-700">Contact</a></span>
  </div>
</footer>
<script>
function lpSrc(){const u=new URLSearchParams(location.search);return 'lp-${slug}'+(u.get('utm_source')?'/'+u.get('utm_source'):'');}
async function lpGo(sku){
  sku=sku||window._lpSku||'growth';
  const url=(document.getElementById('lpUrl')?.value||'').trim();
  const email=(document.getElementById('lpEmail')?.value||'').trim();
  if(!url){document.getElementById('lpUrl')?.focus();return;}
  if(!email||!email.includes('@')){document.getElementById('lpEmail')?.focus();return;}
  const btn=document.getElementById('lpBtn');btn.disabled=true;btn.textContent='Creating your secure checkout…';
  const r=await fetch('/api/orders',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({url,email,sku,source:lpSrc()})}).then(r=>r.json()).catch(()=>null);
  if(r?.checkoutUrl)location.href=r.checkoutUrl;
  else if(r?.dashboard)location.href=r.dashboard;
  else{btn.disabled=false;btn.textContent='Try again →';}
}
// plan picker — any [data-pick] button sets the SKU and scrolls to the form
document.querySelectorAll('[data-pick]').forEach(b=>b.addEventListener('click',()=>{
  window._lpSku=b.dataset.pick;
  const btn=document.getElementById('lpBtn');if(btn&&b.dataset.label)btn.textContent=b.dataset.label;
  document.getElementById('offer')?.scrollIntoView({behavior:'smooth'});
}));
// live proof screenshots — real submission evidence pulled from the proof wall
fetch('/api/proof-wall?n=4').then(r=>r.json()).then(d=>{
  const w=document.getElementById('lpProof');if(!w||!d.items?.length)return;
  w.innerHTML=d.items.slice(0,4).map(p=>\`<a href="/proof/" class="block"><img src="/\${p.shot}" loading="lazy" alt="\${p.directory} listing proof" class="w-full aspect-[4/3] object-cover rounded-lg border hairline"><div class="mt-1.5 text-[11px] text-ink-400 truncate">\${p.directory}</div></a>\`).join('');
}).catch(()=>{});
fetch('/api/public/stats').then(r=>r.json()).then(s=>{
  document.querySelectorAll('[data-stat]').forEach(el=>{const v=s[el.dataset.stat];if(v!=null)el.textContent=typeof v==='number'?v.toLocaleString():v});
}).catch(()=>{});
</script>
<script>try{navigator.sendBeacon('/api/pv',new Blob([JSON.stringify({p:location.pathname,r:document.referrer||''})],{type:'application/json'}))}catch(e){}</script>`;
  mkdirSync(`web/lp/${slug}`, { recursive: true });
  writeFileSync(`web/lp/${slug}/index.html`, html);
  console.log(`built /lp/${slug}/`);
}

// ── shared section builders ───────────────────────────────────────────────────
const CHK = '<svg class="w-4 h-4 mt-0.5 shrink-0" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="8" fill="#0e4f38" opacity=".12"/><path d="M5 8l2 2 4-4" stroke="#0e4f38" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const sec = (inner, cls = 'py-16 md:py-20') => `<section class="${cls}">${inner}</section>`;
const wrap = inner => `<div class="max-w-4xl mx-auto px-5">${inner}</div>`;
const h2 = t => `<h2 class="font-display text-[28px] md:text-4xl tracking-tight leading-[1.15]">${t}</h2>`;
const lead = t => `<p class="mt-4 text-ink-500 text-[16px] leading-relaxed">${t}</p>`;

const statsBar = `
<div class="mt-10 grid grid-cols-2 sm:grid-cols-4 gap-6 max-w-2xl mx-auto text-center">
  ${[['directories', 'verified directories'], ['screenshots', 'proof screenshots'], ['verified', 'listings verified live'], ['verified_week', 'verified this week']].map(([k, l]) => `
  <div><div class="font-display text-2xl md:text-3xl" data-stat="${k}">—</div><div class="text-[11px] uppercase tracking-wider text-ink-400 mt-1">${l}</div></div>`).join('')}
</div>`;

const steps = (a, b, c) => sec(wrap(`
  <div class="grid md:grid-cols-3 gap-8">${[a, b, c].map(([n, t, d]) => `
    <div class="relative"><div class="num">${n}</div>
      <div class="mt-4 font-display text-lg">${t}</div>
      <div class="mt-2 text-[14px] text-ink-500 leading-relaxed">${d}</div></div>`).join('')}
  </div>`), 'py-14 bg-paper-50');

const checklist = (title, items, note = '') => sec(wrap(`
  <div class="max-w-2xl mx-auto">${h2(title)}
    <div class="mt-8 space-y-3.5">${items.map(i => `<div class="flex gap-3">${CHK}<div class="text-[15px] leading-relaxed">${i}</div></div>`).join('')}</div>
    ${note ? `<p class="mt-6 text-[13px] text-ink-400">${note}</p>` : ''}
  </div>`));

const compare = rows => sec(wrap(`
  <div class="overflow-x-auto"><table class="w-full text-[13.5px] min-w-[640px]">
    <thead><tr class="text-left border-b hairline"><th class="py-3 pr-4 text-ink-400 font-semibold text-[11px] uppercase tracking-wider"></th>
      <th class="py-3 pr-4 text-pine-700 font-semibold text-[11px] uppercase tracking-wider">RankViper</th>
      <th class="py-3 pr-4 text-ink-400 font-semibold text-[11px] uppercase tracking-wider">SEO agencies</th>
      <th class="py-3 text-ink-400 font-semibold text-[11px] uppercase tracking-wider">Fiverr gigs</th></tr></thead>
    <tbody>${rows.map(([k, us, ag, fv]) => `
      <tr class="border-b hairline"><td class="py-3.5 pr-4 font-semibold">${k}</td>
        <td class="py-3.5 pr-4 text-pine-800">${us}</td><td class="py-3.5 pr-4 text-ink-500">${ag}</td><td class="py-3.5 text-ink-500">${fv}</td></tr>`).join('')}
    </tbody></table></div>`));

const proofStrip = () => sec(wrap(`
  <div class="text-center">${h2('Proof, not promises')}
    <p class="mt-4 text-ink-500 text-[15px] max-w-xl mx-auto">Every accepted listing is photographed. These are real screenshots from real customer runs — pull any row and the evidence is there.</p>
    <div id="lpProof" class="mt-8 grid grid-cols-2 md:grid-cols-4 gap-4"></div>
    <a href="/proof/" class="mt-5 inline-block text-[13px] text-pine-700 underline">browse the full public proof wall →</a>
  </div>`), 'py-16 bg-paper-50');

const guarantee = () => sec(wrap(`
  <div class="max-w-3xl mx-auto"><div class="card p-8 md:p-10 !border-pine-300 bg-gradient-to-br from-pine-50/70 to-paper text-center">
    <div class="text-[11px] font-bold uppercase tracking-[.2em] text-pine-600">In writing, not implied</div>
    <div class="mt-3 font-display text-2xl md:text-[32px] tracking-tight">The 60-day verified-listing guarantee</div>
    <p class="mt-4 text-ink-500 text-[15px] leading-relaxed max-w-xl mx-auto">Every plan carries a published verified count — 15, 25, 40 or 60 live listings depending on tier. If your run lands short within 60 days we keep submitting at our expense until it lands, or refund the shortfall. The full terms are public on the <a href="/refund/" class="text-pine-700 underline">refund page</a>.</p>
    <div class="mt-6 flex flex-wrap justify-center gap-x-8 gap-y-2 text-[13px] text-ink-500">
      <span><b class="text-ink-800">Screenshot</b> on every accepted listing</span>
      <span><b class="text-ink-800">CSV export</b> with account logins</span>
      <span><b class="text-ink-800">You own</b> every account permanently</span>
    </div>
  </div></div>`));

const faq = items => sec(wrap(`
  <div class="max-w-3xl mx-auto">${h2('Questions, answered straight')}
    <div class="mt-8 space-y-3">${items.map(([q2, a]) => `
      <details class="card p-5"><summary class="font-semibold text-[15px] flex items-center justify-between cursor-pointer list-none">${q2}<span class="text-pine-600 text-xl leading-none">+</span></summary>
        <p class="mt-3 text-[14px] text-ink-500 leading-relaxed">${a}</p></details>`).join('')}
    </div></div>`));

const finalCTA = (headline, sub) => sec(wrap(`
  <div class="max-w-3xl mx-auto text-center">
    ${h2(headline)}
    <p class="mt-4 text-ink-500 text-[15.5px] leading-relaxed max-w-xl mx-auto">${sub}</p>
    <div class="mt-7 flex flex-wrap justify-center gap-3">
      <a href="#offer" class="btn px-8 py-3.5 text-[15px]">Start now</a>
      <a href="/pricing/" class="btn-ghost px-8 py-3.5 text-[15px]">Compare all plans</a>
    </div>
    <p class="mt-8 text-[13px] text-ink-400 italic max-w-xl mx-auto">P.S. — Every day your citations are missing, AI engines are learning to recommend someone else. The run starts the moment you check out; the clock on your guarantee starts the same day.</p>
  </div>`), 'py-16 md:py-20 bg-pine-50/50 border-t hairline');

const leadForm = (btn, sub = 'Secure Stripe checkout · instant dashboard · work starts same day', sku = 'growth') => `
<div id="offer" class="card p-6 md:p-7 max-w-md mx-auto mt-8 shadow-lg">
  <input id="lpUrl" type="url" required placeholder="https://yourwebsite.com" class="tin">
  <input id="lpEmail" type="email" required placeholder="you@company.com" class="tin mt-3">
  <button id="lpBtn" onclick="lpGo('${sku}')" class="btn w-full mt-4 py-3.5 text-[15px]">${btn}</button>
  <div class="mt-3 text-center text-[11px] text-ink-400">${sub}</div>
</div>`;

const heroSec = (eyebrow, h1, sub, btn, sub2, sku) => sec(`
  <div class="max-w-3xl mx-auto px-5 text-center">
    <div class="label justify-center">${eyebrow}</div>
    <h1 class="mt-5 font-display text-[38px] md:text-[54px] font-medium tracking-tight leading-[1.07]">${h1}</h1>
    <p class="mt-5 text-ink-500 text-[16.5px] leading-relaxed max-w-xl mx-auto">${sub}</p>
    ${leadForm(btn, sub2, sku)}
  </div>
  ${statsBar}`, 'pt-16 md:pt-24 pb-14 bg-gradient-to-b from-pine-50/60 to-paper');

// ══════════════════════════════════════════════════════════════════════════════
// 1. /lp/ai-seo/ — Google Ads: "AI SEO", "ChatGPT ranking", "GEO" intent
// ══════════════════════════════════════════════════════════════════════════════
lp({
  slug: 'ai-seo',
  title: 'Get Your Business Named by ChatGPT, Perplexity & Gemini | RankViper',
  desc: 'Your customers ask AI engines who to buy from — and AI names businesses with strong citation footprints. RankViper builds the footprint, fixes the signals, and tracks the answers. Done for you, guaranteed in writing.',
  hero: heroSec(
    'The new front page of the internet',
    'When customers ask ChatGPT who to buy from —<br><em class="text-pine-600">does it name you?</em>',
    'Try it now. Open ChatGPT and ask "who\'s the best [your service] in [your city]?" If a competitor appears and you don\'t, that\'s not bad luck — it\'s a missing citation footprint, and it\'s costing you the fastest-growing channel in search.',
    'Fix my AI visibility — $97.99 once',
    'Growth plan · ~150 directories · guaranteed 40 verified live listings · 30-day AI tracking',
    'growth'),
  body: `
${sec(wrap(`
  <div class="max-w-2xl mx-auto">
    ${h2('Search didn\'t die. It moved — and most businesses haven\'t noticed')}
    ${lead('ChatGPT alone handles over a billion queries a day. Perplexity, Gemini, Copilot and the AI box on Google itself now answer "who should I hire" directly — with two or three named businesses, not ten blue links.')}
    ${lead('Those names don\'t come from your keyword rankings. They come from <b>corroboration</b>: how consistently the internet\'s directories, registries and review platforms confirm your business exists, what it does, and who it serves.')}
    <div class="mt-8 card p-6 bg-amber-50/60 !border-amber-200">
      <div class="font-semibold text-[15px]">The uncomfortable part</div>
      <p class="mt-2 text-[14px] text-ink-600 leading-relaxed">If AI engines can't corroborate you, they recommend whoever they can — usually the competitor with the messier website but the cleaner directory footprint. Visibility on AI answers is now won or lost off your website, and almost nobody sells the fix at small-business prices.</p>
    </div>
  </div>`))}
${steps(
  ['1', 'We map the gap', 'Your business gets scraped, scored and run through live AI-answer checks across ChatGPT, Perplexity, Gemini and Grok — you see exactly which engines know you and which don\'t, before paying for anything.'],
  ['2', 'We build the footprint', 'Verified submissions to the real 438-directory catalog with unique copy per listing, plus the entity signals (schema, knowledge-graph presence) engines corroborate from. Humans claim the tier-1 platforms on concierge plans.'],
  ['3', 'We measure the change', 'AI citation checks run at day 0 and day 30 against the same prompts. Your dashboard shows the actual engine answers — not a confidence score, the literal responses — so the delta is undeniable.'])}
${checklist('What a Growth run includes', [
  '<b>~150 verified directory submissions</b> — every platform in our catalog that fits your business, each with its own written description',
  '<b>Screenshot proof per listing</b> — photographed evidence on your live dashboard, not a "submitted" spreadsheet',
  '<b>Accounts you own</b> — real signups under dedicated emails; export every login in one CSV',
  '<b>AI citation tracking</b> — day-0 and day-30 answer checks across four engines, with competitor share-of-voice',
  '<b>Weekly verification</b> — live links rechecked during your monitoring window; drops and rejections flagged automatically',
  '<b>Guaranteed 40 verified live listings</b> — or we keep working at our cost. It\'s in writing.',
], 'Need more? The All-in-One ($397) adds human concierge work on tier-1 platforms, aggregator pushes (Foursquare, Data Axle, Localeze, TomTom, OSM) and the on-page fix kit.')}
${compare([
  ['Cost for ~40 verified citations', '$97.99 once', '$800–2,000+ retainers', '$30–80 per gig, quality lottery'],
  ['Proof of work', 'Screenshot per listing, live dashboard', 'Monthly PDF you can\'t verify', 'A collage if you\'re lucky'],
  ['Listing ownership', 'Yours — CSV with logins', 'Often theirs (rental model)', 'Frequently lost or shared'],
  ['AI visibility tracking', 'Built in — 4 engines', 'Usually a separate tool (+$)', 'Not offered'],
  ['Guarantee', '40 verified in 60 days, written', 'Rarely specified', 'None'],
])}
${proofStrip()}
${sec(wrap(`
  <div class="max-w-3xl mx-auto text-center">
    ${h2('One payment. Permanent assets.')}
    ${lead('Yext rents you listings that vanish when you cancel. Agencies bill monthly for work you can\'t audit. Our model is deliberately one-time: pay once, own every listing forever, keep the logins, keep the dashboard.')}
    ${leadForm('Start my AI visibility run — $97.99', 'Secure Stripe checkout · work starts same day · 60-day guarantee', 'growth')}
    <div class="mt-4 text-[12.5px] text-ink-400">Comparing tiers? <a href="/pricing/" class="text-pine-700 underline">All plans from $47.99</a> — or add AI monitoring for $17.99/mo.</div>
  </div>`))}
${guarantee()}
${faq([
  ['Does this actually change what ChatGPT says about me?', 'AI engines corroborate businesses across directories, registries and review platforms before naming them — that\'s documented behavior, and it\'s what our day-0/day-30 checks measure. Building a complete, consistent citation footprint is the single biggest lever a small business has on AI answers. We can\'t control an LLM, but we build the evidence base it reads — and we show you the measured change.'],
  ['How is this different from regular SEO?', 'Traditional SEO fights for positions in a list of links. AI answers skip the list — they name two or three businesses. The signals overlap partly (citations help both) but AI visibility weights corroboration and entity clarity far heavier than backlinks. You can rank on Google page one and still be invisible to ChatGPT.'],
  ['How fast until I see results?', 'Submissions land over the first week and verify as directories review them — most verified listings appear within 2–4 weeks. The day-30 AI citation check is your honest measurement point; engines update their picture of you as the footprint lands.'],
  ['What exactly is "verified"?', 'A listing counts when its public profile page exists, responds, and shows your business — we recheck weekly during monitoring and photograph it. Pending, rejected or parked submissions don\'t count toward your guarantee.'],
  ['Do you need access to my website?', 'No — directory work needs only your business details, which we scrape from your site and you confirm. Only the optional on-page fix kit needs a login (WordPress/Shopify), and you can revoke it after.'],
  ['Is this a subscription?', 'The listings run is one-time — you own everything permanently. Optional add-ons (Monitor, Site Guard, Autopilot) are monthly and cancelable, but the core product is deliberately pay-once because listings shouldn\'t be rented.'],
  ['What if listings get rejected?', 'Rejections are normal — some directories are picky. We resubmit or substitute platforms automatically until your guaranteed count lands. Rejected submissions never count toward the guarantee.'],
  ['Why is it so much cheaper than an agency?', 'Submissions are semi-automated with human verification — you pay for outcomes, not retainer hours and account-manager overhead. BrightLocal charges ~$3.20 per citation; Growth works out near $0.96 per guaranteed listing.'],
])}
${finalCTA('Your competitors\' names are already in the answers', 'Every week the footprint gap widens — citations compound, and the business AI learns first is the one it keeps naming. The run starts today; the guarantee clock starts the same day.')}`,
});

// ══════════════════════════════════════════════════════════════════════════════
// 2. /lp/directory-submissions/ — buying-intent keywords
// ══════════════════════════════════════════════════════════════════════════════
lp({
  slug: 'directory-submissions',
  title: 'Directory Submission Service — Verified, Photographed, Guaranteed | RankViper',
  desc: 'Hand-verified submissions to up to 150 real directories. Unique copy per listing, accounts you own with a CSV of logins, screenshot proof on every acceptance, and a guaranteed verified count — in writing.',
  hero: heroSec(
    'Done-for-you citation building',
    '150 real directories.<br><em class="text-pine-600">Submitted. Verified. Photographed.</em>',
    'Not a spreadsheet of "submitted" links you can\'t check. Real accounts on real directories, unique descriptions per listing, and photographic proof of every accepted placement on a live dashboard you keep forever.',
    'Start my submission run — $97.99',
    'Growth · ~150 directories · guaranteed 40 verified live in 60 days — or we keep working free',
    'growth'),
  body: `
${sec(wrap(`
  <div class="max-w-2xl mx-auto">
    ${h2('The dirty secret of the submissions industry')}
    ${lead('Most "directory submission" services fall into two buckets: cheap gigs that paste one description into spun-up junk sites, and agencies that charge $15/citation for a spreadsheet you can\'t verify.')}
    ${lead('Both fail the same test: <b>show me the live listing.</b> We built RankViper around that test. Every directory in our 438-entry catalog was probed for a working submission path before it earned a row. Every accepted listing gets photographed. Every account login gets exported to you.')}
    <div class="mt-8 card p-6 bg-amber-50/60 !border-amber-200">
      <div class="font-semibold text-[15px]">"Submitted" is not a deliverable</div>
      <p class="mt-2 text-[14px] text-ink-600 leading-relaxed">A submission that never gets reviewed, gets rejected, or lands on a directory nobody indexes produces nothing. That\'s why our guarantees count <b>verified live listings</b> — public profile pages that respond — and why rejections automatically trigger substitutes.</p>
    </div>
  </div>`))}
${steps(
  ['1', 'We build your kit', 'Your site is scraped once and turned into a structured business profile — name, NAP, descriptions at three lengths, categories, socials, founding year — the fields directories actually ask for. Gaps get flagged before the run, not discovered mid-way.'],
  ['2', 'We submit + shepherd', 'Paced submissions across your matched directories — real signups, CAPTCHAs solved, confirmation emails clicked, "already listed" cases flagged into a NAP-consistency worklist instead of silently skipped.'],
  ['3', 'You audit the proof', 'Live dashboard per order: every directory, its status, its account email, its screenshot. Weekly rechecks during monitoring. CSV export with logins — the "report with logins" BrightLocal charges $3.20/citation to produce.'])}
${checklist('Every run includes', [
  '<b>The real catalog</b> — 438 platforms we\'ve probed for a live submission path; published openly at rankviper.com/directories/ so you can judge before paying',
  '<b>Unique copy per directory</b> — descriptions written from your kit per platform, never copy-paste (duplicate content is what gets listings flagged)',
  '<b>Dedicated account emails</b> — each signup under an email you can recover; the accounts are yours, not ours',
  '<b>Confirmation emails clicked</b> — the step that turns "submitted" into "published", handled automatically',
  '<b>NAP-consistency flagging</b> — directories already listing you with wrong/old details get queued for a correction check instead of skipped',
  '<b>Weekly live verification</b> — links rechecked during your monitoring window; drops trigger alerts, not silent decay',
  '<b>Written guarantee</b> — 15/25/40/60 verified listings by plan, or we keep submitting at our cost',
])}
${compare([
  ['Price per verified citation', '~$0.96 (Growth)', '$3.20+ (BrightLocal benchmark)', '$0.30 but unverified'],
  ['Proof of work', 'Screenshot per accepted listing', 'PDF report, links you audit yourself', 'None or a collage'],
  ['Copy quality', 'Unique per directory', 'Varies by package', 'One description pasted everywhere'],
  ['Account ownership', 'CSV export with logins — yours', 'Often held by the agency', 'Frequently lost'],
  ['Dropped-listing handling', 'Weekly rechecks + alerts', 'Rechecks cost extra', 'Never checked'],
  ['Guarantee', 'Verified count in writing, 60 days', 'Volume promised, verification rare', 'None'],
])}
${proofStrip()}
${sec(wrap(`
  <div class="max-w-3xl mx-auto">
    <div class="text-center">${h2('Pick your run')}</div>
    <div class="mt-8 grid sm:grid-cols-3 gap-4 text-left">
      ${[
        ['Starter', '$47.99', 'up to 50 directories', 'guaranteed 15 verified', 'starter', 'Start Starter — $47.99'],
        ['Growth', '$97.99', '~150 directories', 'guaranteed 40 verified · monitoring', 'growth', 'Start Growth — $97.99', true],
        ['All-in-One', '$397', 'everything + concierge humans', 'tier-1 platforms + aggregators + fix kit', 'bundle', 'Start All-in-One — $397'],
      ].map(([n, p, f1, f2, sku, label, hot]) => `
      <div class="card p-5 ${hot ? '!border-pine-500 relative' : ''}">${hot ? '<span class="absolute -top-2.5 left-4 pill bg-pine-100 text-pine-700">most chosen</span>' : ''}
        <div class="font-semibold">${n} — <span class="font-display">${p}</span></div>
        <div class="text-[13px] text-ink-500 mt-1.5 leading-relaxed">${f1}<br>${f2}</div>
        <button data-pick="${sku}" data-label="${label}" class="mt-4 ${hot ? 'btn' : 'btn-ghost'} w-full py-2.5 text-sm">Select ${n}</button>
      </div>`).join('')}
    </div>
    ${leadForm('Start Growth — $97.99', 'Secure Stripe checkout · instant dashboard · work starts same day')}
  </div>`))}
${guarantee()}
${faq([
  ['Are directory submissions still safe for SEO?', 'Yes — when they\'re real. Google devalued mass junk-directory links over a decade ago, and we don\'t touch that tier. What remains — maps, registries, review platforms, niche catalogs — is legitimate business data that search engines and AI answer engines both corroborate from. Real directories, real accounts, real proof.'],
  ['Do I keep the listings forever?', 'Yes. Every account is created under a dedicated email exported to you in the CSV — the listings are your property, not a rental. If you never buy from us again, everything stays live under your ownership.'],
  ['What if a directory rejects or drops my listing?', 'Rejections are factored into the guarantee — they trigger resubmission or a substitute directory automatically. Verified links are rechecked weekly during monitoring; if a live listing drops, you\'re alerted and it gets re-queued.'],
  ['What does "verified live" mean exactly?', 'The public profile URL exists and responds — not "submission accepted" or "pending review". We photograph each verified listing and store the live URL for weekly rechecks.'],
  ['How long does a run take?', 'Submissions pace over 3–7 days (unnaturally fast submission bursts look like spam to directories). Verification trails review times — most plans hit their guaranteed count inside 3–5 weeks, well inside the 60-day guarantee window.'],
  ['Can I pick which directories you use?', 'The catalog is published publicly — browse it at rankviper.com/directories/ before you pay. Runs submit to every directory that fits your business type and country; if specific platforms matter to you, mention it in the intake notes.'],
  ['Why not just use Fiverr?', 'Fiverr gigs typically paste one description into low-quality directories and deliver a screenshot collage — no verification, no unique copy, no logins, no guarantee. You\'d pay less and receive nothing durable. Our pricing is close; the deliverable isn\'t.'],
  ['What happens after I pay?', 'You land on a private order dashboard immediately. Within hours the kit is built and submissions begin — you watch each directory move from queued to submitted to verified, with screenshots appearing as proofs land.'],
])}
${finalCTA('The run starts the moment you check out', 'Listings you own, screenshots you can audit, a guarantee in writing — for less than most agencies charge to audit your citations.')}`,
});

// ══════════════════════════════════════════════════════════════════════════════
// 3. /lp/free-listings/ — FB/IG cold traffic, free-offer lead magnet
// ══════════════════════════════════════════════════════════════════════════════
lp({
  slug: 'free-listings',
  title: '5 Real Business Listings, Free — With Screenshot Proof | RankViper',
  desc: 'We submit your business to 5 real directories free — real accounts, unique copy, screenshot proof on a live dashboard. No card, no trial, no catch. The listings are yours permanently.',
  hero: heroSec(
    'Free — no card required',
    '5 real listings for your business.<br><em class="text-pine-600">Free. Photographed. Yours to keep.</em>',
    'We\'ll submit your business to five real directories — actual accounts, unique descriptions, confirmation emails clicked — and photograph every accepted listing on your private dashboard. The same pipeline paying customers get, at zero cost, so you can watch it work before deciding anything.',
    'Claim my 5 free listings',
    'Free forever · no card · no trial that converts · the accounts belong to you',
    'free'),
  body: `
${sec(wrap(`
  <div class="max-w-2xl mx-auto">
    ${h2('"Free" usually means a trap. This one means a demo.')}
    ${lead('Here\'s the honest business model: nobody believes "verified submissions with screenshot proof" until they see it on <b>their own business</b>. So we put the product in your hands — five real submissions on the same pipeline, the same dashboard, the same proof as paid plans.')}
    ${lead('If five free listings convince you the other ~145 are worth $97.99, we both win. If not, you keep the listings, the logins and the dashboard — permanently, no card ever asked for.')}
  </div>`))}
${steps(
  ['1', 'Enter your site + email', 'We build your listing kit from your website — business name, description, categories, contact details — and queue the run immediately. Nothing else needed.'],
  ['2', 'Watch it happen live', 'Your private dashboard shows each directory in real time: queued → submitted → verified. Confirmation emails get clicked automatically; screenshots land as acceptances do.'],
  ['3', 'Keep all of it', 'The five listings, the accounts, the logins, the dashboard — yours forever. If you want the full run later, plans start at $47.99 and nothing you got free is taken away.'])}
${checklist('What the free run actually gives you', [
  '<b>5 real directory submissions</b> — the highest-fit platforms from our vetted 438-directory catalog for your business type',
  '<b>Unique descriptions</b> — written from your business kit, not a template pasted five times',
  '<b>Screenshot proof</b> — every accepted listing photographed on your live dashboard',
  '<b>A private order dashboard</b> — live status per directory, the same view paying customers use',
  '<b>Accounts you own</b> — real signups; the logins are yours, listed right on the dashboard',
  '<b>Zero payment details</b> — we literally cannot charge you; no card is ever collected for the free run',
])}
${sec(wrap(`
  <div class="max-w-2xl mx-auto">
    ${h2('Why listings matter in the first place')}
    ${lead('When ChatGPT, Perplexity or Google\'s AI answers "who\'s the best [service] near me," they corroborate businesses across directories, registries and review platforms before naming them. Businesses with thin or inconsistent footprints don\'t get named — they get skipped for whoever has the cleaner one.')}
    ${lead('Your five free listings are the first real entries in that footprint. Most businesses have fewer than they think — run a search for your own business name right now and count what comes back.')}
  </div>`))}
${proofStrip()}
${sec(wrap(`
  <div class="max-w-3xl mx-auto text-center">
    ${h2('Claim your five')}
    ${lead('Two fields, sixty seconds, and the run is live. You\'ll watch submissions land on your dashboard before you\'ve finished your coffee.')}
    ${leadForm('Claim my 5 free listings', 'No card · no subscription · no expiry — listings stay yours', 'free')}
  </div>`))}
${faq([
  ['What\'s the actual catch?', 'There isn\'t one — it\'s a product demo, not a trial. Free runs are the same pipeline as paid runs, just capped at five directories. If it impresses you, plans start at $47.99. If it doesn\'t, you keep everything free forever.'],
  ['Do I have to enter a card?', 'No. The free run never asks for payment details — there\'s no checkout step at all.'],
  ['Will the listings expire or get deleted?', 'No. They\'re real accounts on real directories under emails you can recover — permanent like anything we do for money.'],
  ['Which directories will I get?', 'The five highest-fit platforms for your business type from our vetted catalog — real platforms with working submission paths, not padding. The full catalog is public at rankviper.com/directories/.'],
  ['Is my email safe?', 'It sends you your dashboard link and a short results sequence — a few emails over a couple of weeks. Nothing sold, nothing shared, and deleting your data is one email away.'],
  ['What if I\'m already listed somewhere?', 'Then you\'ll see it flagged on the dashboard — which is useful information itself, since already-listed entries often carry stale or inconsistent NAP details worth fixing.'],
])}
${finalCTA('Sixty seconds. Five listings. Zero dollars.', 'The worst case is five free citations and a working dashboard you keep forever. The best case is you\'ve found the service that fixes your entire citation footprint.')}`,
});

// ══════════════════════════════════════════════════════════════════════════════
// 4. /lp/agency/ — white-label reseller pitch for agencies
// ══════════════════════════════════════════════════════════════════════════════
lp({
  slug: 'agency',
  title: 'White-Label Citations + AI Visibility for Agencies | RankViper',
  desc: 'Resell verified directory runs and AI visibility tracking under your agency\'s brand. Unbranded client dashboards, scheduled neutral reports, portfolio view, and screenshot proof your clients will love — while we do the work invisibly.',
  hero: heroSec(
    'For agencies & consultants',
    'Sell citation runs under<br><em class="text-pine-600">your brand. Not ours.</em>',
    'Your clients get clean, unbranded dashboards with live progress, screenshot proof and scheduled email reports. We do the submissions, verification and monitoring invisibly behind you. You set the price, keep the relationship, keep the margin.',
    'Start reselling — $297/mo',
    'Agency seat · white-label on every client order · portfolio view · cancel anytime',
    'agency'),
  body: `
${sec(wrap(`
  <div class="max-w-2xl mx-auto">
    ${h2('The service your clients already pay for — without hiring the team')}
    ${lead('Citation building is the most-requested, least-loved deliverable in local SEO: tedious to fulfill, impossible to fake well, and the first thing clients scrutinize when they question their retainer.')}
    ${lead('RankViper is the fulfillment layer. You sell the package at your price — we submit, verify, photograph and monitor — your client sees a branded dashboard that looks like your own platform. Our name appears nowhere.')}
    <div class="mt-8 card p-6 bg-pine-50/70 !border-pine-200">
      <div class="font-semibold text-[15px]">The margin math</div>
      <p class="mt-2 text-[14px] text-ink-600 leading-relaxed">Bill a client $400 for a citation package that costs you $97.99. Bundle monthly visibility reports into a $500/mo retainer that costs you $17.99 in monitoring. Two client runs a month and the Agency seat pays for itself — everything after is margin on work nobody on your team has to do.</p>
    </div>
  </div>`))}
${steps(
  ['1', 'Take the Agency seat', '$297/mo (or $2,970/yr — two months free). The seat unlocks white-label on every order under your account plus the portfolio view of all client runs.'],
  ['2', 'Order runs per client', 'Buy any public plan per client — Starter through All-in-One — at our public prices. White-label activates automatically; nothing extra to configure per order.'],
  ['3', 'Forward + bill', 'Send your client the neutral dashboard link, or schedule the branded monthly report straight to their inbox. You bill at your price; the relationship and the margin stay entirely yours.'])}
${checklist('What white-label actually covers', [
  '<b>Unbranded client dashboards</b> — "SEO Performance Report" styling, no RankViper logo, no links back to us anywhere in the client-facing view',
  '<b>Scheduled client reports</b> — set your client\'s email per order and they receive a neutral-branded progress report monthly: counts, live links, AI citation scores',
  '<b>PDF reports</b> — per-order branded reports for proposals, audits and renewals',
  '<b>Screenshot proof</b> — every accepted listing photographed; when a client asks "what did I pay for," the answer is one link',
  '<b>CSV export with logins</b> — the deliverable agencies charge $3.20/citation to produce, included free',
  '<b>Portfolio view</b> — all client orders in one list with live status; no spreadsheet tracking',
  '<b>Margin protection</b> — we never brand, never contact your clients, never appear in anything they see',
])}
${sec(wrap(`
  <div class="text-center">${h2('Proof your clients will actually check')}
    <p class="mt-4 text-ink-500 text-[15px] max-w-xl mx-auto">The retention killer in agency work is unverifiable deliverables. When every listing carries a screenshot and a live URL, your client audits the work themselves — and stops asking.</p>
    <div id="lpProof" class="mt-8 grid grid-cols-2 md:grid-cols-4 gap-4"></div>
  </div>`), 'py-16 bg-paper-50')}
${sec(wrap(`
  <div class="max-w-3xl mx-auto text-center">
    ${h2('Start with one client run')}
    ${lead('Take the seat, run one client through a Growth order, forward the dashboard. If the client reaction isn\'t "this is the clearest report you\'ve ever sent me," cancel the seat and keep the listings anyway.')}
    ${leadForm('Start reselling — $297/mo', 'Stripe checkout · white-label activates on your first order · cancel anytime', 'agency')}
    <div class="mt-4 text-[12.5px] text-ink-400">Annual option: <b>$2,970/yr</b> — two months free, selectable at checkout.</div>
  </div>`))}
${guarantee()}
${faq([
  ['Will my clients ever see the RankViper name?', 'No. Client-facing dashboards, PDF reports and scheduled emails are all neutral-branded — "SEO Performance Report" styling with no RankViper logo or links. The only place our name appears is your own Stripe receipts.'],
  ['How does billing work — can clients pay you directly?', 'You buy client runs at our public prices and bill clients however you already do — invoice, retainer, package. Your pricing, contracts and margins stay entirely yours; we\'re invisible fulfillment.'],
  ['Is there a client or order limit?', 'No — unlimited client orders under the seat. The portfolio view lists them all with live status. The seat covers white-labeling and the multi-client tooling, not the runs themselves.'],
  ['Can I get a report sent straight to my client?', 'Yes — set the client\'s email on any order and a neutral-branded progress report goes to them monthly. They never know we exist; they think your platform sent it.'],
  ['What happens if I cancel the seat?', 'Existing orders stay live and keep working — listings are permanent. New orders simply stop being neutral-branded. No lock-in, no export fees, no hostage-taking.'],
  ['Can I mark up the plans?', 'That\'s the entire model. Buy Growth at $97.99, sell the citation package at $400. Bundle monitoring at your price. We\'re your cost of goods — the retail price is your business.'],
  ['Do you handle the "already listed" problem?', 'Yes — when a submission hits an existing listing, a NAP-consistency task is queued to check the existing entry against your client\'s correct details and request corrections. Agencies bill hours for exactly this.'],
])}
${finalCTA('Your next client report could look like this tomorrow', 'One seat, one client run, one forwarded dashboard — that\'s the whole pitch test. If the proof doesn\'t sell it for you, nothing on this page will.')}`,
});

// robots.txt — LPs are paid-traffic pages, keep them out of organic index
let rb = readFileSync('web/robots.txt', 'utf8');
if (!rb.includes('/lp/')) {
  rb += '\nDisallow: /lp/\n';
  writeFileSync('web/robots.txt', rb);
  console.log('robots.txt: +/lp/');
}
