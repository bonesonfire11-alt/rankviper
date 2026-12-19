// scripts/build-lp.mjs — paid-traffic landing pages under /lp/.
// Long-form sales pages with a dedicated LP design system (inline CSS —
// independent of app.css). Structure: wide split hero → problem → mechanism →
// deliverables → comparison → live proof → offer → dark guarantee → FAQ → close.
import { writeFileSync, mkdirSync, readFileSync } from 'fs';
import { head, LOGO } from './lib/shell.mjs';

// ── LP design system ──────────────────────────────────────────────────────────
const LP_CSS = `
:root{--pine:#0e4f38;--pine2:#14684a;--pineD:#0a3a2a;--paper:#faf8f3;--cream:#f4f0e6;--ink:#221f19;--mut:#6b6558;--line:#e8e2d4;--amber:#b45309}
.lp-wrap{max-width:74rem;margin:0 auto;padding:0 1.5rem}
.lp-narrow{max-width:46rem;margin:0 auto}
.lp-eyebrow{display:inline-flex;align-items:center;gap:.5rem;font-size:.72rem;font-weight:700;letter-spacing:.22em;text-transform:uppercase;color:var(--pine)}
.lp-eyebrow::before{content:'';width:1.6rem;height:2px;background:var(--pine)}
.lp-h1{font-family:inherit;font-size:clamp(2.5rem,4.6vw,3.9rem);font-weight:600;line-height:1.06;letter-spacing:-.025em;color:var(--ink)}
.lp-h1 em,.lp-h2 em{font-style:italic;color:var(--pine)}
.lp-h2{font-size:clamp(1.85rem,3.2vw,2.6rem);font-weight:600;line-height:1.15;letter-spacing:-.02em;color:var(--ink)}
.lp-h3{font-size:1.05rem;font-weight:700;color:var(--ink)}
.lp-lead{font-size:1.075rem;line-height:1.75;color:var(--mut);margin-top:1.1rem}
.lp-btn{display:inline-flex;align-items:center;justify-content:center;gap:.55rem;width:100%;
  background:linear-gradient(135deg,var(--pine) 0%,var(--pine2) 100%);color:#fff;
  font-weight:700;font-size:1rem;border:none;cursor:pointer;border-radius:999px;
  padding:1.05rem 2rem;box-shadow:0 10px 28px -8px rgba(14,79,56,.55),inset 0 1px 0 rgba(255,255,255,.15);
  transition:transform .15s,box-shadow .15s;text-decoration:none}
.lp-btn:hover{transform:translateY(-2px);box-shadow:0 16px 36px -8px rgba(14,79,56,.6)}
.lp-btn:active{transform:translateY(0)}
.lp-btn:disabled{opacity:.7;cursor:wait;transform:none}
.lp-btn-o{display:inline-flex;align-items:center;justify-content:center;gap:.5rem;border:1.5px solid var(--pine);
  color:var(--pine);font-weight:700;font-size:1rem;border-radius:999px;padding:1rem 2rem;cursor:pointer;background:transparent;
  transition:background .15s,transform .15s;text-decoration:none}
.lp-btn-o:hover{background:rgba(14,79,56,.06);transform:translateY(-2px)}
.lp-btn-sm{font-size:.85rem;padding:.7rem 1.6rem}
.lp-input{width:100%;padding:.95rem 1.15rem;border:1.5px solid var(--line);border-radius:.8rem;
  font-size:.95rem;background:#fff;color:var(--ink);outline:none;transition:border .15s,box-shadow .15s}
.lp-input:focus{border-color:var(--pine);box-shadow:0 0 0 3px rgba(14,79,56,.12)}
.lp-card{background:#fff;border:1px solid var(--line);border-radius:1.25rem;
  box-shadow:0 6px 24px -10px rgba(30,25,15,.10)}
.lp-chip{display:inline-flex;align-items:center;gap:.45rem;background:#fff;border:1px solid var(--line);
  border-radius:999px;padding:.45rem .95rem;font-size:.8rem;font-weight:600;color:var(--mut)}
.lp-num{font-size:3.2rem;font-weight:600;color:var(--pine);opacity:.28;line-height:1;font-style:italic}
.lp-check{flex:none;width:1.35rem;height:1.35rem;border-radius:50%;background:rgba(14,79,56,.1);
  display:inline-flex;align-items:center;justify-content:center;margin-top:.15rem}
.lp-check svg{width:.8rem;height:.8rem}
.lp-sec{padding:4.5rem 0}
.lp-sec-alt{background:var(--cream)}
.lp-dark{background:linear-gradient(160deg,var(--pineD),var(--pine));color:var(--paper)}
.lp-dark .lp-h2{color:#fff}
.lp-callout{border-left:4px solid var(--amber);background:#fef9ec;border-radius:0 1rem 1rem 0;padding:1.4rem 1.6rem;margin-top:2rem}
.lp-callout-pine{border-left-color:var(--pine);background:rgba(14,79,56,.06)}
.lp-table{width:100%;border-collapse:separate;border-spacing:0;font-size:.92rem;min-width:680px}
.lp-table th{padding:1rem 1.1rem;text-align:left;font-size:.7rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--mut);border-bottom:2px solid var(--line)}
.lp-table th.us{background:rgba(14,79,56,.08);color:var(--pine);border-top-left-radius:.9rem;border-top-right-radius:.9rem}
.lp-table td{padding:1rem 1.1rem;border-bottom:1px solid var(--line);vertical-align:top;line-height:1.5;color:var(--mut)}
.lp-table td.us{background:rgba(14,79,56,.05);color:var(--pineD);font-weight:600}
.lp-table tr:last-child td.us{border-bottom-left-radius:.9rem;border-bottom-right-radius:.9rem}
.lp-table tr:hover td{background:rgba(0,0,0,.015)}
.lp-table tr:hover td.us{background:rgba(14,79,56,.07)}
.lp-faq{border:1px solid var(--line);border-radius:1rem;background:#fff;overflow:hidden}
.lp-faq summary{padding:1.15rem 1.4rem;font-weight:600;font-size:.98rem;color:var(--ink);cursor:pointer;
  display:flex;justify-content:space-between;align-items:center;list-style:none;gap:1rem}
.lp-faq summary::-webkit-details-marker{display:none}
.lp-faq summary .x{flex:none;width:1.6rem;height:1.6rem;border-radius:50%;background:var(--cream);
  display:inline-flex;align-items:center;justify-content:center;color:var(--pine);font-size:1.15rem;font-weight:400;transition:transform .2s}
.lp-faq[open] summary .x{transform:rotate(45deg);background:var(--pine);color:#fff}
.lp-faq .a{padding:0 1.4rem 1.3rem;font-size:.93rem;line-height:1.7;color:var(--mut)}
.lp-stat-n{font-size:clamp(1.9rem,3vw,2.6rem);font-weight:600;color:var(--ink);letter-spacing:-.02em}
.lp-plan{position:relative;transition:transform .18s,box-shadow .18s}
.lp-plan:hover{transform:translateY(-4px);box-shadow:0 18px 40px -14px rgba(30,25,15,.18)}
.lp-plan.hot{border:2px solid var(--pine)}
.lp-plan .tag{position:absolute;top:-.7rem;left:1.3rem;background:var(--pine);color:#fff;font-size:.68rem;
  font-weight:700;letter-spacing:.12em;text-transform:uppercase;border-radius:999px;padding:.3rem .8rem}
.lp-img{transition:transform .25s,box-shadow .25s}
.lp-img:hover{transform:translateY(-4px) scale(1.02);box-shadow:0 14px 34px -10px rgba(30,25,15,.25)}
/* sticky bottom CTA — appears after scrolling past the hero */
#lpBar{position:fixed;left:0;right:0;bottom:0;z-index:60;background:rgba(250,248,243,.94);backdrop-filter:blur(8px);
  border-top:1px solid var(--line);transform:translateY(110%);transition:transform .3s;display:flex;align-items:center;justify-content:center;gap:1rem;padding:.75rem 1rem}
#lpBar.on{transform:none}
html{scroll-behavior:smooth}
@media (max-width:860px){.lp-sec{padding:3rem 0}.lp-split{grid-template-columns:1fr!important}.lp-hero-form{margin-top:2.2rem}}
`;

function lp({ title, desc, slug, heroL, heroForm, body }) {
  const html = head({
    title, desc, canonical: `https://rankviper.com/lp/${slug}/`,
    extraHead: `<meta name="robots" content="noindex,nofollow"><style>${LP_CSS}</style>`,
  }) + `
<header style="position:sticky;top:0;z-index:50;background:rgba(250,248,243,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)">
  <nav class="lp-wrap" style="display:flex;align-items:center;justify-content:space-between;height:64px">
    <a href="/" style="display:flex;align-items:center;gap:.6rem;text-decoration:none">${LOGO}
      <span class="font-display" style="font-size:1.25rem;letter-spacing:-.01em;color:var(--ink)">Rank<em style="color:var(--pine)">Viper</em></span></a>
    <a href="#offer" class="lp-btn lp-btn-sm" style="width:auto">Get started</a>
  </nav>
</header>

<section class="lp-sec-alt" style="padding:4.5rem 0 5rem">
  <div class="lp-wrap lp-split" style="display:grid;grid-template-columns:1.15fr .85fr;gap:3.5rem;align-items:center">
    <div>${heroL}</div>
    <div class="lp-hero-form">${heroForm}</div>
  </div>
</section>
${body}
<div id="lpBar"><span style="font-size:.85rem;font-weight:600;color:var(--mut)" id="lpBarMsg">Verified listings, screenshot proof, 60-day guarantee</span><a href="#offer" class="lp-btn lp-btn-sm" style="width:auto">Get started →</a></div>

<footer style="border-top:1px solid var(--line);padding:2rem 0;margin-top:0">
  <div class="lp-wrap" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:1rem;font-size:.78rem;color:var(--mut)">
    <span>© ${new Date().getFullYear()} RankViper — verified directory submissions &amp; AI visibility</span>
    <span style="display:flex;gap:1.4rem"><a href="/privacy/" style="color:inherit">Privacy</a><a href="/terms/" style="color:inherit">Terms</a><a href="/refund/" style="color:inherit">Refunds</a><a href="/contact/" style="color:inherit">Contact</a></span>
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
document.querySelectorAll('[data-pick]').forEach(b=>b.addEventListener('click',()=>{
  window._lpSku=b.dataset.pick;
  const btn=document.getElementById('lpBtn');if(btn&&b.dataset.label)btn.textContent=b.dataset.label;
  document.getElementById('offer')?.scrollIntoView({behavior:'smooth'});
}));
// live proof screenshots + live stats
fetch('/api/proof-wall?n=4').then(r=>r.json()).then(d=>{
  const w=document.getElementById('lpProof');if(!w||!d.items?.length)return;
  w.innerHTML=d.items.slice(0,4).map(p=>\`<a href="/proof/" class="lp-img block"><img src="/\${p.shot}" loading="lazy" alt="\${p.directory} listing proof" style="width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:.9rem;border:1px solid var(--line)"><div style="margin-top:.5rem;font-size:.75rem;color:var(--mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">\${p.directory}</div></a>\`).join('');
}).catch(()=>{});
fetch('/api/public/stats').then(r=>r.json()).then(s=>{
  document.querySelectorAll('[data-stat]').forEach(el=>{const v=s[el.dataset.stat];if(v!=null)el.textContent=typeof v==='number'?v.toLocaleString():v});
}).catch(()=>{});
// sticky bottom CTA after hero
const bar=document.getElementById('lpBar');
addEventListener('scroll',()=>{const y=scrollY;bar.classList.toggle('on',y>700&&Math.abs(y-(document.getElementById('offer')?.getBoundingClientRect().top+y-innerHeight/2))>400)},{passive:true});
</script>
<script>try{navigator.sendBeacon('/api/pv',new Blob([JSON.stringify({p:location.pathname,r:document.referrer||''})],{type:'application/json'}))}catch(e){}</script>`;
  mkdirSync(`web/lp/${slug}`, { recursive: true });
  writeFileSync(`web/lp/${slug}/index.html`, html);
  console.log(`built /lp/${slug}/`);
}

// ── shared blocks ─────────────────────────────────────────────────────────────
const CHK = `<span class="lp-check"><svg viewBox="0 0 16 16" fill="none"><path d="M3.5 8.5l3 3 6-6.5" stroke="#0e4f38" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;

const wrap = inner => `<div class="lp-wrap">${inner}</div>`;
const sec = (inner, cls = 'lp-sec') => `<section class="${cls}">${inner}</section>`;
const h2 = t => `<h2 class="lp-h2">${t}</h2>`;
const lead = t => `<p class="lp-lead">${t}</p>`;

const formCard = (btn, sub, sku = 'growth', heading = 'Start your run') => `
<div class="lp-card" id="offer" style="padding:1.8rem;position:relative">
  <div style="font-size:.68rem;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:var(--pine)">${heading}</div>
  <input id="lpUrl" type="url" required placeholder="https://yourwebsite.com" class="lp-input" style="margin-top:.9rem">
  <input id="lpEmail" type="email" required placeholder="you@company.com" class="lp-input" style="margin-top:.7rem">
  <button id="lpBtn" onclick="lpGo('${sku}')" class="lp-btn" style="margin-top:1rem">${btn}</button>
  <div style="margin-top:.8rem;text-align:center;font-size:.72rem;color:var(--mut);line-height:1.5">${sub}</div>
  <div style="margin-top:1rem;padding-top:.9rem;border-top:1px solid var(--line);display:flex;justify-content:center;gap:1.1rem;font-size:.7rem;color:var(--mut)">
    <span>✓ Stripe secure</span><span>✓ Instant dashboard</span><span>✓ Written guarantee</span>
  </div>
</div>`;

const heroL = (eyebrow, h1, sub, chips = []) => `
  <span class="lp-eyebrow">${eyebrow}</span>
  <h1 class="lp-h1" style="margin-top:1.1rem">${h1}</h1>
  <p class="lp-lead" style="max-width:34rem">${sub}</p>
  <div style="display:flex;flex-wrap:wrap;gap:.55rem;margin-top:1.6rem">${chips.map(c => `<span class="lp-chip">${c}</span>`).join('')}</div>`;

const statsBar = sec(wrap(`
  <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:2rem;max-width:52rem;margin:0 auto;text-align:center">
    ${[['directories', 'verified directories'], ['screenshots', 'proof screenshots'], ['verified', 'listings verified live'], ['verified_week', 'verified this week']].map(([k, l]) => `
    <div><div class="lp-stat-n font-display" data-stat="${k}">—</div>
      <div style="font-size:.7rem;text-transform:uppercase;letter-spacing:.14em;color:var(--mut);margin-top:.4rem">${l}</div></div>`).join('')}
  </div>`), 'lp-sec' + ' lp-sec-alt'.replace('lp-sec-alt', 'lp-sec-alt'));

const steps = (intro, a, b, c) => sec(wrap(`
  <div class="lp-narrow" style="text-align:center">${h2(intro)}</div>
  <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:2.5rem;margin-top:3rem" class="lp-split">
    ${[a, b, c].map(([n, t, d]) => `
    <div><div class="lp-num font-display">${n}</div>
      <div class="lp-h3" style="margin-top:1rem">${t}</div>
      <div style="margin-top:.6rem;font-size:.92rem;color:var(--mut);line-height:1.7">${d}</div></div>`).join('')}
  </div>`), 'lp-sec lp-sec-alt');

const checklist = (title, items, note = '') => sec(wrap(`
  <div class="lp-narrow">${h2(title)}
    <div style="margin-top:2.2rem;display:grid;gap:1.1rem">${items.map(i => `
      <div style="display:flex;gap:.9rem;align-items:flex-start">${CHK}<div style="font-size:.98rem;line-height:1.65">${i}</div></div>`).join('')}</div>
    ${note ? `<p style="margin-top:1.8rem;font-size:.85rem;color:var(--mut)">${note}</p>` : ''}
  </div>`));

const compare = rows => sec(wrap(`
  <div class="lp-narrow" style="text-align:center;margin-bottom:2.5rem">${h2('How it actually compares')}</div>
  <div style="overflow-x:auto"><table class="lp-table">
    <thead><tr><th></th><th class="us">RankViper</th><th>SEO agencies</th><th>Fiverr gigs</th></tr></thead>
    <tbody>${rows.map(([k, us, ag, fv]) => `
      <tr><td style="font-weight:700;color:var(--ink)">${k}</td><td class="us">${us}</td><td>${ag}</td><td>${fv}</td></tr>`).join('')}
    </tbody></table></div>`));

const proofStrip = (title = 'Proof, not promises', sub = 'Every accepted listing is photographed. Real screenshots from real customer runs — pull any row and the evidence is there.') => sec(wrap(`
  <div style="text-align:center">${h2(title)}
    <p class="lp-lead" style="max-width:36rem;margin-left:auto;margin-right:auto">${sub}</p>
    <div id="lpProof" style="display:grid;grid-template-columns:repeat(4,1fr);gap:1.2rem;margin-top:2.5rem" class="lp-split"></div>
    <a href="/proof/" style="display:inline-block;margin-top:1.6rem;font-size:.85rem;color:var(--pine);font-weight:600">browse the full public proof wall →</a>
  </div>`), 'lp-sec lp-sec-alt');

const guarantee = () => sec(wrap(`
  <div class="lp-narrow" style="text-align:center">
    <div class="lp-eyebrow" style="color:#9fd4b8">In writing, not implied</div>
    <h2 class="lp-h2" style="margin-top:1.2rem">The 60-day verified-listing guarantee</h2>
    <p class="lp-lead" style="color:#c8d8cf">Every plan carries a published verified count — 15, 25, 40 or 60 live listings depending on tier. If your run lands short within 60 days, we keep submitting at our expense until it lands — or refund the shortfall. Full terms are public on the <a href="/refund/" style="color:#9fd4b8">refund page</a>.</p>
    <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:1rem;margin-top:2rem">
      ${['Screenshot on every accepted listing', 'CSV export with account logins', 'You own every account permanently'].map(t => `
        <span style="display:inline-flex;align-items:center;gap:.5rem;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.15);border-radius:999px;padding:.55rem 1.1rem;font-size:.82rem">${t}</span>`).join('')}
    </div>
  </div>`), 'lp-sec lp-dark');

const faq = items => sec(wrap(`
  <div class="lp-narrow" style="text-align:center">${h2('Questions, answered straight')}</div>
  <div class="lp-narrow" style="margin-top:2.5rem;display:grid;gap:.9rem">${items.map(([q2, a]) => `
    <details class="lp-faq"><summary>${q2}<span class="x">+</span></summary><div class="a">${a}</div></details>`).join('')}
  </div>`));

const finalCTA = (headline, sub, ps) => sec(wrap(`
  <div class="lp-narrow" style="text-align:center">
    ${h2(headline)}
    <p class="lp-lead" style="color:#c8d8cf;max-width:36rem;margin-left:auto;margin-right:auto">${sub}</p>
    <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:.9rem;margin-top:2rem">
      <a href="#offer" class="lp-btn" style="width:auto;padding:1.05rem 2.6rem">Start now →</a>
      <a href="/pricing/" class="lp-btn-o" style="border-color:#9fd4b8;color:#e8f2ec">Compare all plans</a>
    </div>
    <p style="margin-top:2.4rem;font-size:.85rem;color:#9fb8ab;font-style:italic;max-width:34rem;margin-left:auto;margin-right:auto;line-height:1.7">P.S. — ${ps}</p>
  </div>`), 'lp-sec lp-dark');

// ══════════════════════════════════════════════════════════════════════════════
// 1. /lp/ai-seo/
// ══════════════════════════════════════════════════════════════════════════════
lp({
  slug: 'ai-seo',
  title: 'Get Your Business Named by ChatGPT, Perplexity & Gemini | RankViper',
  desc: 'Your customers ask AI engines who to buy from — and AI names businesses with strong citation footprints. RankViper builds the footprint, fixes the signals, and tracks the answers. Done for you, guaranteed in writing.',
  heroL: heroL('The new front page of the internet',
    'When customers ask ChatGPT who to buy from —<br><em>does it name you?</em>',
    'Try it now. Open ChatGPT and ask "who\'s the best [your service] in [your city]?" If a competitor appears and you don\'t, that\'s not bad luck — it\'s a missing citation footprint, and it\'s costing you the fastest-growing channel in search.',
    ['438 vetted directories', 'Screenshot proof per listing', '4 AI engines tracked', 'Written 60-day guarantee']),
  heroForm: formCard('Fix my AI visibility — $97.99', 'Growth plan · ~150 directories · guaranteed 40 verified live listings · 30-day AI tracking', 'growth', 'Get started — one payment'),
  body: `
${sec(wrap(`
  <div class="lp-narrow">
    ${h2('Search didn\'t die. It moved — and most businesses haven\'t noticed')}
    ${lead('ChatGPT alone handles over a billion queries a day. Perplexity, Gemini, Copilot and the AI box on Google itself now answer "who should I hire" directly — with two or three named businesses, not ten blue links.')}
    ${lead('Those names don\'t come from your keyword rankings. They come from <b>corroboration</b>: how consistently the internet\'s directories, registries and review platforms confirm your business exists, what it does, and who it serves.')}
    <div class="lp-callout"><div class="lp-h3">The uncomfortable part</div>
      <p style="margin-top:.5rem;font-size:.93rem;color:#7c5a1e;line-height:1.7">If AI engines can't corroborate you, they recommend whoever they can — usually the competitor with the messier website but the cleaner directory footprint. Visibility on AI answers is now won or lost off your website, and almost nobody sells the fix at small-business prices.</p>
    </div>
  </div>`))}
${statsBar}
${steps('How we make AI engines name you',
  ['1', 'We map the gap', 'Your business gets scraped, scored and run through live AI-answer checks across ChatGPT, Perplexity, Gemini and Grok — you see exactly which engines know you and which don\'t, before paying for anything.'],
  ['2', 'We build the footprint', 'Verified submissions to the real 438-directory catalog with unique copy per listing, plus the entity signals engines corroborate from. Humans claim the tier-1 platforms on concierge plans.'],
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
  <div class="lp-narrow" style="text-align:center">
    ${h2('One payment. Permanent assets.')}
    ${lead('Yext rents you listings that vanish when you cancel. Agencies bill monthly for work you can\'t audit. Our model is deliberately one-time: pay once, own every listing forever, keep the logins, keep the dashboard.')}
    ${formCard('Start my AI visibility run — $97.99', 'Secure Stripe checkout · work starts same day · 60-day guarantee', 'growth', 'Begin — one payment')}
    <div style="margin-top:1rem;font-size:.82rem;color:var(--mut)">Comparing tiers? <a href="/pricing/" style="color:var(--pine);font-weight:600">All plans from $47.99</a> — or add AI monitoring for $17.99/mo.</div>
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
${finalCTA('Your competitors\' names are already in the answers',
  'Every week the footprint gap widens — citations compound, and the business AI learns first is the one it keeps naming.',
  'Every day your citations are missing, AI engines are learning to recommend someone else. The run starts the moment you check out; the clock on your guarantee starts the same day.')}`,
});

// ══════════════════════════════════════════════════════════════════════════════
// 2. /lp/directory-submissions/
// ══════════════════════════════════════════════════════════════════════════════
lp({
  slug: 'directory-submissions',
  title: 'Directory Submission Service — Verified, Photographed, Guaranteed | RankViper',
  desc: 'Hand-verified submissions to up to 150 real directories. Unique copy per listing, accounts you own with a CSV of logins, screenshot proof on every acceptance, and a guaranteed verified count — in writing.',
  heroL: heroL('Done-for-you citation building',
    '150 real directories.<br><em>Submitted. Verified. Photographed.</em>',
    'Not a spreadsheet of "submitted" links you can\'t check. Real accounts on real directories, unique descriptions per listing, and photographic proof of every accepted placement on a live dashboard you keep forever.',
    ['Unique copy per directory', 'CSV export with logins', 'Weekly live-link rechecks', 'Rejections auto-substituted']),
  heroForm: formCard('Start my submission run — $97.99', 'Growth · ~150 directories · guaranteed 40 verified live in 60 days — or we keep working free', 'growth', 'Start your run'),
  body: `
${sec(wrap(`
  <div class="lp-narrow">
    ${h2('The dirty secret of the submissions industry')}
    ${lead('Most "directory submission" services fall into two buckets: cheap gigs that paste one description into spun-up junk sites, and agencies that charge $15/citation for a spreadsheet you can\'t verify.')}
    ${lead('Both fail the same test: <b>show me the live listing.</b> We built RankViper around that test. Every directory in our 438-entry catalog was probed for a working submission path before it earned a row. Every accepted listing gets photographed. Every account login gets exported to you.')}
    <div class="lp-callout"><div class="lp-h3">"Submitted" is not a deliverable</div>
      <p style="margin-top:.5rem;font-size:.93rem;color:#7c5a1e;line-height:1.7">A submission that never gets reviewed, gets rejected, or lands on a directory nobody indexes produces nothing. That\'s why our guarantees count <b>verified live listings</b> — public profile pages that respond — and why rejections automatically trigger substitutes.</p>
    </div>
  </div>`))}
${statsBar}
${steps('What a run actually looks like',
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
  <div class="lp-narrow" style="text-align:center">${h2('Pick your run')}</div>
  <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:1.4rem;margin-top:2.5rem" class="lp-split">
    ${[
      ['Starter', '$47.99', 'Up to 50 directories · guaranteed 15 verified live listings', 'starter', 'Start Starter — $47.99'],
      ['Growth', '$97.99', '~150 directories · guaranteed 40 verified · 30-day monitoring', 'growth', 'Start Growth — $97.99', true],
      ['All-in-One', '$397', 'Everything + human concierge on tier-1 + aggregators + on-page fix kit', 'bundle', 'Start All-in-One — $397'],
    ].map(([n, p, f, sku, label, hot]) => `
    <div class="lp-card lp-plan ${hot ? 'hot' : ''}" style="padding:1.7rem">${hot ? '<span class="tag">Most chosen</span>' : ''}
      <div style="font-weight:700;font-size:1rem">${n}</div>
      <div class="font-display" style="font-size:2.1rem;margin-top:.3rem;color:var(--ink)">${p}</div>
      <div style="font-size:.85rem;color:var(--mut);margin-top:.7rem;line-height:1.6">${f}</div>
      <button data-pick="${sku}" data-label="${label}" class="${hot ? 'lp-btn' : 'lp-btn-o'}" style="margin-top:1.2rem;font-size:.88rem;padding:.75rem 1rem">Select ${n}</button>
    </div>`).join('')}
  </div>
  ${formCard('Start Growth — $97.99', 'Secure Stripe checkout · instant dashboard · work starts same day')}`))}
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
${finalCTA('The run starts the moment you check out',
  'Listings you own, screenshots you can audit, a guarantee in writing — for less than most agencies charge to audit your citations.',
  'Every week without a citation footprint is a week your competitors\' one compounds. Starter begins at $47.99 — and the guarantee means the only thing at risk is staying invisible.')}`,
});

// ══════════════════════════════════════════════════════════════════════════════
// 3. /lp/free-listings/
// ══════════════════════════════════════════════════════════════════════════════
lp({
  slug: 'free-listings',
  title: '5 Real Business Listings, Free — With Screenshot Proof | RankViper',
  desc: 'We submit your business to 5 real directories free — real accounts, unique copy, screenshot proof on a live dashboard. No card, no trial, no catch. The listings are yours permanently.',
  heroL: heroL('Free — no card required',
    '5 real listings for your business.<br><em>Free. Photographed. Yours to keep.</em>',
    'We\'ll submit your business to five real directories — actual accounts, unique descriptions, confirmation emails clicked — and photograph every accepted listing on your private dashboard. The same pipeline paying customers get, at zero cost, so you can watch it work before deciding anything.',
    ['No card ever asked', 'Same pipeline as paid plans', 'Live private dashboard', 'Yours permanently']),
  heroForm: formCard('Claim my 5 free listings', 'Free forever · no card · no trial that converts · the accounts belong to you', 'free', 'Claim the free run'),
  body: `
${sec(wrap(`
  <div class="lp-narrow">
    ${h2('"Free" usually means a trap. This one means a demo.')}
    ${lead('Here\'s the honest business model: nobody believes "verified submissions with screenshot proof" until they see it on <b>their own business</b>. So we put the product in your hands — five real submissions on the same pipeline, the same dashboard, the same proof as paid plans.')}
    ${lead('If five free listings convince you the other ~145 are worth $97.99, we both win. If not, you keep the listings, the logins and the dashboard — permanently, no card ever asked for.')}
    <div class="lp-callout lp-callout-pine"><div class="lp-h3">Why we can afford to do this</div>
      <p style="margin-top:.5rem;font-size:.93rem;color:var(--pineD);line-height:1.7">Submissions are semi-automated with human verification — the marginal cost of five directories is small. The expensive part of this industry is trust, and the cheapest way to earn it is to show you the product working on your business, not to promise.</p>
    </div>
  </div>`))}
${statsBar}
${steps('Sixty seconds to a live run',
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
  <div class="lp-narrow">
    ${h2('Why listings matter in the first place')}
    ${lead('When ChatGPT, Perplexity or Google\'s AI answers "who\'s the best [service] near me," they corroborate businesses across directories, registries and review platforms before naming them. Businesses with thin or inconsistent footprints don\'t get named — they get skipped for whoever has the cleaner one.')}
    ${lead('Your five free listings are the first real entries in that footprint. Most businesses have fewer than they think — run a search for your own business name right now and count what comes back.')}
  </div>`), 'lp-sec lp-sec-alt')}
${proofStrip('Real submissions, real screenshots', 'This is what lands on your dashboard — the same photographic proof paying customers get, on your own business, free.')}
${sec(wrap(`
  <div class="lp-narrow" style="text-align:center">
    ${h2('Claim your five')}
    ${lead('Two fields, sixty seconds, and the run is live. You\'ll watch submissions land on your dashboard before you\'ve finished your coffee.')}
    ${formCard('Claim my 5 free listings', 'No card · no subscription · no expiry — listings stay yours', 'free', 'Claim the free run')}
  </div>`))}
${faq([
  ['What\'s the actual catch?', 'There isn\'t one — it\'s a product demo, not a trial. Free runs are the same pipeline as paid runs, just capped at five directories. If it impresses you, plans start at $47.99. If it doesn\'t, you keep everything free forever.'],
  ['Do I have to enter a card?', 'No. The free run never asks for payment details — there\'s no checkout step at all.'],
  ['Will the listings expire or get deleted?', 'No. They\'re real accounts on real directories under emails you can recover — permanent like anything we do for money.'],
  ['Which directories will I get?', 'The five highest-fit platforms for your business type from our vetted catalog — real platforms with working submission paths, not padding. The full catalog is public at rankviper.com/directories/.'],
  ['Is my email safe?', 'It sends you your dashboard link and a short results sequence — a few emails over a couple of weeks. Nothing sold, nothing shared, and deleting your data is one email away.'],
  ['What if I\'m already listed somewhere?', 'Then you\'ll see it flagged on the dashboard — which is useful information itself, since already-listed entries often carry stale or inconsistent NAP details worth fixing.'],
])}
${finalCTA('Sixty seconds. Five listings. Zero dollars.',
  'The worst case is five free citations and a working dashboard you keep forever. The best case is you\'ve found the service that fixes your entire citation footprint.',
  'If you\'re still hesitating on a free offer, run a search for your own business name first. Most owners are surprised by how thin their footprint actually is.')}`,
});

// ══════════════════════════════════════════════════════════════════════════════
// 4. /lp/agency/
// ══════════════════════════════════════════════════════════════════════════════
lp({
  slug: 'agency',
  title: 'White-Label Citations + AI Visibility for Agencies | RankViper',
  desc: 'Resell verified directory runs and AI visibility tracking under your agency\'s brand. Unbranded client dashboards, scheduled neutral reports, portfolio view, and screenshot proof your clients will love — while we do the work invisibly.',
  heroL: heroL('For agencies & consultants',
    'Sell citation runs under<br><em>your brand. Not ours.</em>',
    'Your clients get clean, unbranded dashboards with live progress, screenshot proof and scheduled email reports. We do the submissions, verification and monitoring invisibly behind you. You set the price, keep the relationship, keep the margin.',
    ['Zero RankViper branding', 'Scheduled client reports', 'Portfolio view', 'Cancel anytime']),
  heroForm: formCard('Start reselling — $297/mo', 'Agency seat · white-label on every client order · portfolio view · cancel anytime', 'agency', 'Agency seat'),
  body: `
${sec(wrap(`
  <div class="lp-narrow">
    ${h2('The service your clients already pay for — without hiring the team')}
    ${lead('Citation building is the most-requested, least-loved deliverable in local SEO: tedious to fulfill, impossible to fake well, and the first thing clients scrutinize when they question their retainer.')}
    ${lead('RankViper is the fulfillment layer. You sell the package at your price — we submit, verify, photograph and monitor — your client sees a branded dashboard that looks like your own platform. Our name appears nowhere.')}
    <div class="lp-callout lp-callout-pine"><div class="lp-h3">The margin math</div>
      <p style="margin-top:.5rem;font-size:.93rem;color:var(--pineD);line-height:1.7">Bill a client $400 for a citation package that costs you $97.99. Bundle monthly visibility reports into a $500/mo retainer that costs you $17.99 in monitoring. Two client runs a month and the Agency seat pays for itself — everything after is margin on work nobody on your team has to do.</p>
    </div>
  </div>`))}
${statsBar}
${steps('How the reseller flow works',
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
${proofStrip('Proof your clients will actually check', 'The retention killer in agency work is unverifiable deliverables. When every listing carries a screenshot and a live URL, your client audits the work themselves — and stops asking.')}
${sec(wrap(`
  <div class="lp-narrow" style="text-align:center">
    ${h2('Start with one client run')}
    ${lead('Take the seat, run one client through a Growth order, forward the dashboard. If the client reaction isn\'t "this is the clearest report you\'ve ever sent me," cancel the seat and keep the listings anyway.')}
    ${formCard('Start reselling — $297/mo', 'Stripe checkout · white-label activates on your first order · cancel anytime', 'agency', 'Agency seat')}
    <div style="margin-top:1rem;font-size:.82rem;color:var(--mut)">Annual option: <b>$2,970/yr</b> — two months free, selectable at checkout.</div>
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
${finalCTA('Your next client report could look like this tomorrow',
  'One seat, one client run, one forwarded dashboard — that\'s the whole pitch test. If the proof doesn\'t sell it for you, nothing on this page will.',
  'The agencies that win retainers in 2026 are the ones whose deliverables clients can verify themselves. That\'s exactly what your clients will see.')}`,
});

// robots.txt — LPs are paid-traffic pages, keep them out of organic index
let rb = readFileSync('web/robots.txt', 'utf8');
if (!rb.includes('/lp/')) {
  rb += '\nDisallow: /lp/\n';
  writeFileSync('web/robots.txt', rb);
  console.log('robots.txt: +/lp/');
}
