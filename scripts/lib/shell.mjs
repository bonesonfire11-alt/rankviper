// scripts/lib/shell.mjs — the shared site shell: head, nav, footer.
// Every public page is built through this so design, buttons, colors, spacing
// stay identical across the whole site. Edit here once → rebuild → everywhere.

export const FAVICON = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cpath d='M16 3 L27 12 L16 29 L5 12 Z' fill='%230e4f38'/%3E%3Ccircle cx='12' cy='11.5' r='1.8' fill='%23faf8f3'/%3E%3Ccircle cx='20' cy='11.5' r='1.8' fill='%23faf8f3'/%3E%3C/svg%3E`;

export const LOGO = `<svg width="28" height="28" viewBox="0 0 32 32" fill="none"><path d="M16 3 L27 12 L16 29 L5 12 Z" fill="#0e4f38"/><circle cx="12" cy="11.5" r="1.8" fill="#faf8f3"/><circle cx="20" cy="11.5" r="1.8" fill="#faf8f3"/><path d="M13 22 L16 26 L19 22" stroke="#faf8f3" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export function head({ title, desc, canonical, extraCss = '', extraHead = '' }) {
  // set SOCIALS=https://x.com/you,https://linkedin.com/company/you at build time
  // → Organization.sameAs is emitted across every generated page
  const socials = (process.env.SOCIALS || '').split(',').map(u => u.trim()).filter(Boolean);
  const sameAs = socials.length ? `,"sameAs":[${socials.map(u => JSON.stringify(u)).join(',')}]` : '';
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<meta name="description" content="${desc}">
${canonical ? `<link rel="canonical" href="${canonical}">` : ''}
<meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}">
<meta property="og:type" content="website">
${canonical ? `<meta property="og:url" content="${canonical}">` : ''}
<meta property="og:site_name" content="RankViper">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${desc}">
<script type="application/ld+json">
{"@context":"https://schema.org","@graph":[
{"@type":"Organization","@id":"https://rankviper.com/#org","name":"RankViper","url":"https://rankviper.com/","description":"Verified directory submissions, answer-first content, and AI visibility tracking — with proof for everything."${sameAs}},
{"@type":"WebSite","@id":"https://rankviper.com/#site","url":"https://rankviper.com/","name":"RankViper","publisher":{"@id":"https://rankviper.com/#org"}},
{"@type":"WebPage","name":"${title.replace(/"/g, '\\"')}","isPartOf":{"@id":"https://rankviper.com/#site"}${canonical ? `,"url":"${canonical}"` : ''}}
]}
</script>
<link rel="icon" href="${FAVICON}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400;0,9..144,500;0,9..144,600;0,9..144,700;1,9..144,400;1,9..144,600&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/app.css?v=2">
<style>
  :root{--mut:#67726a;--err:#a63a2b;--ok:#136545;--warn:#b57614}
  body{background:#faf8f3;color:#161d19;-webkit-font-smoothing:antialiased}
  h1,h2,h3,.display{font-family:Fraunces,Georgia,serif}
  em{font-style:italic;font-weight:500}
  .hairline{border-color:#e8e2d5}
  .card{background:#fffefb;border:1px solid #e8e2d5;border-radius:1rem}
  .lift{transition:transform .3s cubic-bezier(.2,.7,.3,1),box-shadow .3s,border-color .3s}
  .lift:hover{transform:translateY(-2px);box-shadow:0 16px 40px -16px rgba(14,79,56,.16);border-color:#a8d4bd}
  .label{font-size:11px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:#0e4f38;display:flex;align-items:center;gap:10px}
  .label:before{content:'';width:24px;height:1.5px;background:#0e4f38}
  .btn{background:#0e4f38;color:#faf8f3;font-weight:600;border-radius:9999px;transition:.25s;display:inline-block}
  .btn:hover{background:#0a3d2b;transform:translateY(-1px);box-shadow:0 8px 20px -8px rgba(14,79,56,.5)}
  .btn-ghost{border:1.5px solid #d9d2c2;color:#161d19;font-weight:600;border-radius:9999px;transition:.25s;display:inline-block}
  .btn-ghost:hover{border-color:#0e4f38;color:#0e4f38}
  .pill{font-size:11px;padding:3px 10px;border-radius:9999px;font-weight:600;display:inline-block}
  .num{font-family:Fraunces;color:#0e4f38;font-size:14px;font-weight:600;width:30px;height:30px;border:1.5px solid #a8d4bd;border-radius:50%;display:flex;align-items:center;justify-content:center;flex-shrink:0}
  .tick{width:18px;height:18px;border-radius:50%;background:#d8ebe0;color:#0e4f38;font-size:10px;font-weight:800;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;margin-right:8px}
  .xtick{width:18px;height:18px;border-radius:50%;background:#f6e4e0;color:#a63a2b;font-size:10px;font-weight:800;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;margin-right:8px}
  .dot{width:7px;height:7px;border-radius:50%;display:inline-block;margin-right:5px}
  .browser{border:1px solid #e8e2d5;border-radius:14px;overflow:hidden;box-shadow:0 24px 60px -24px rgba(14,79,56,.18)}
  .browser-bar{display:flex;align-items:center;gap:6px;padding:10px 14px;background:#fffefb;border-bottom:1px solid #e8e2d5}
  .bdot{width:9px;height:9px;border-radius:50%}
  .glow{position:absolute;border-radius:50%;filter:blur(90px);pointer-events:none}
  .spin{width:40px;height:40px;border:4px solid #d8ebe0;border-top-color:#0e4f38;border-radius:50%;animation:sp .8s linear infinite}
  @keyframes sp{to{transform:rotate(360deg)}}
  details>summary{cursor:pointer;list-style:none}details>summary::-webkit-details-marker{display:none}
  details[open] .fp{transform:rotate(45deg)}.fp{transition:.2s;color:#0e4f38}
  /* nav collapse — plain media queries baked into every page, so the nav works
     even if the compiled stylesheet fails to load. Desktop from 961px up. */
  .nv-links{display:none}.nv-menu{display:none}
  .nv-btn{display:inline-flex;align-items:center;justify-content:center}
  @media (min-width:961px){
    .nv-links{display:flex}
    .nv-btn{display:none}
    .nv-menu{display:none !important}
  }
  @media (max-width:960px){
    .nv-menu.open{display:block}
  }
  /* forms */
  .tin{background:#fffefb;border:1px solid #e8e2d5;color:#161d19;border-radius:10px;padding:12px 14px;font:inherit;width:100%;font-size:14px}
  .tin:focus{outline:none;border-color:#136545;box-shadow:0 0 0 3px #d8ebe0}
  .chk{color:#67726a;display:flex;gap:8px;align-items:center;font-size:14px}
  table{border-collapse:collapse;width:100%;font-size:14px}
  th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #e8e2d5;vertical-align:top;word-break:break-word}
  th{color:#67726a;font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.04em}
  pre{background:#072c1f;color:#d8ebe0;border-radius:10px;padding:14px;overflow-x:auto;font-size:13px;position:relative}
  .copy{position:absolute;top:8px;right:8px;background:#0e4f38;color:#faf8f3;border:0;border-radius:6px;padding:4px 10px;font-size:12px;cursor:pointer}
  .csv{display:inline-block;margin:8px 0;background:#edf5f0;color:#0e4f38;border:1px solid #a8d4bd;border-radius:9999px;padding:7px 16px;font-size:13px;font-weight:600;cursor:pointer}
  /* comparison tables */
  .vs-table td.yes{color:#0e4f38;font-weight:700;text-align:center}
  .vs-table td.no{color:#98a29a;text-align:center}
  .vs-table td.part{color:#b3541e;font-size:12px}
  .vs-table th:nth-child(3){color:#0e4f38}
  .vs-table td:nth-child(3){background:#f0f7f2}
  /* nav dropdown */
  .navdrop{position:relative}
  .navdrop .panel{position:absolute;top:100%;left:50%;transform:translateX(-50%) translateY(8px);opacity:0;pointer-events:none;transition:.2s;background:#fffefb;border:1px solid #e8e2d5;border-radius:14px;box-shadow:0 24px 50px -20px rgba(14,79,56,.22);padding:10px;min-width:280px;z-index:60}
  .navdrop:hover .panel,.navdrop:focus-within .panel{opacity:1;pointer-events:auto;transform:translateX(-50%) translateY(4px)}
  .navdrop .panel a{display:block;padding:8px 12px;border-radius:8px;font-size:13px;color:#3a463f;font-weight:500}
  .navdrop .panel a:hover{background:#edf5f0;color:#0e4f38}
  .navdrop .panel .cat{font-size:10px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#98a29a;padding:10px 12px 4px}
  .err{color:#a63a2b}
  .pill.ok{background:#d8ebe0;color:#0e4f38}.pill.bad{background:#f6e4e0;color:#a63a2b}.pill.warn{background:#f5ecd7;color:#8a5c10}
  .spin-sm{display:inline-block;width:16px;height:16px;border:2px solid #d8ebe0;border-top-color:#0e4f38;border-radius:50%;animation:sp 1s linear infinite}
  ${extraCss}
</style>
${extraHead}
</head>`;
}

export function nav({ ctaText = 'Start a run', ctaHref = '/#pricing' } = {}) {
  return `<body>
<header class="sticky top-0 z-50 bg-paper/90 backdrop-blur border-b hairline">
  <nav class="max-w-6xl mx-auto flex items-center justify-between px-5 h-[68px]">
    <a href="/" class="flex items-center gap-2.5">
      ${LOGO}
      <span class="font-display text-xl tracking-tight">Rank<em class="text-pine-600">Viper</em></span>
    </a>
    <div class="nv-links items-center gap-5 xl:gap-7 text-[13.5px] font-medium text-ink-500 whitespace-nowrap">
      <div class="navdrop">
        <a class="hover:text-ink-900 transition cursor-pointer">Services <span class="text-[9px]">▾</span></a>
        <div class="panel">
          <a href="/on-page-seo/"><b class="block font-semibold">On-page SEO</b><span class="block text-[12px] font-normal" style="color:var(--mut)">47-check audit + fix kit</span></a>
          <a href="/off-page-seo/"><b class="block font-semibold">Off-page SEO</b><span class="block text-[12px] font-normal" style="color:var(--mut)">Verified directory citations</span></a>
          <a href="/content-autopilot/"><b class="block font-semibold">Content autopilot</b><span class="block text-[12px] font-normal" style="color:var(--mut)">Articles that rank and get cited</span></a>
          <a href="/process/" class="!text-pine-700 font-bold border-t hairline mt-1 pt-2.5">How it works →</a>
        </div>
      </div>
      <div class="navdrop">
        <a href="/tools/" class="hover:text-ink-900 transition cursor-pointer">Free tools <span class="text-[9px]">▾</span></a>
        <div class="panel">
          <div class="cat">Technical</div>
          <a href="/tools/robots-test/">Robots.txt tester</a>
          <a href="/tools/redirect-check/">Redirect checker</a>
          <a href="/tools/llms-gen/">llms.txt generator</a>
          <div class="cat">On-page</div>
          <a href="/tools/serp-preview/">SERP preview</a>
          <a href="/tools/meta-check/">Meta tag checker</a>
          <div class="cat">AI research</div>
          <a href="/tools/kw-cluster/">Keyword clustering</a>
          <a href="/tools/content-brief/">Content briefs</a>
          <a href="/tools/" class="!text-pine-700 font-bold border-t hairline mt-1 pt-2.5">All 24 free tools →</a>
        </div>
      </div>
      <a href="/visibility/" class="hover:text-ink-900 transition">AI visibility</a>
      <a href="/pricing/" class="hover:text-ink-900 transition">Pricing</a>
      <a href="/blog/" class="hover:text-ink-900 transition">Blog</a>
      <a href="/process/" class="hover:text-ink-900 transition">Process</a>
    </div>
    <div class="flex items-center gap-3">
      <a href="/account" id="accountLink" class="btn-ghost px-5 py-2 text-sm hidden sm:inline-flex">Sign in</a>
      <a href="${ctaHref}" class="btn px-5 py-2.5 text-sm">${ctaText}</a>
      <button id="menuBtn" class="nv-btn btn-ghost px-3.5 py-2 text-sm" aria-label="menu" aria-controls="mobileMenu" aria-expanded="false">☰</button>
    </div>
  </nav>
  <div id="mobileMenu" class="nv-menu hidden border-t hairline bg-paper px-5 py-4 text-[14px] font-medium text-ink-700">
    <div class="cat" style="font-size:10px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#98a29a;padding:4px 0">Services</div>
    <a href="/on-page-seo/" class="block py-2">On-page SEO</a>
    <a href="/off-page-seo/" class="block py-2">Off-page SEO</a>
    <a href="/content-autopilot/" class="block py-2">Content autopilot</a>
    <a href="/process/" class="block py-2">How it works</a>
    <div class="cat" style="font-size:10px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#98a29a;padding:14px 0 4px">More</div>
    <a href="/tools/" class="block py-2">Free tools</a>
    <a href="/visibility/" class="block py-2">AI visibility</a>
    <a href="/blog/" class="block py-2">Blog</a>
    <a href="/pricing/" class="block py-2">Pricing</a>
    <a href="/account" class="block py-2 sm:hidden">Sign in</a>
  </div>
</header>
<script>fetch('/api/auth/me').then(r=>r.json()).then(m=>{if(m.customer){const a=document.getElementById('accountLink');if(a)a.textContent='My account';}}).catch(()=>{})</script>
<script>document.getElementById("menuBtn")?.addEventListener("click",function(){const m=document.getElementById("mobileMenu");m?.classList.toggle("hidden");m?.classList.toggle("open");this.setAttribute("aria-expanded",m&&!m.classList.contains("hidden")?"true":"false")})</script>
<script>if(!window.fetch)return;document.addEventListener('click',e=>{const n=e.target.closest('.navdrop > a');if(n&&window.innerWidth<961&&n.getAttribute('href')){e.preventDefault();window.location=n.href;}})</script>
<script>try{navigator.sendBeacon('/api/pv',new Blob([JSON.stringify({p:location.pathname,r:document.referrer||''})],{type:'application/json'}))}catch(e){}</script>`;
}

export function footer() {
  const y = new Date().getFullYear();
  return `<footer class="bg-pine-900 text-pine-100/70 mt-0">
  <div class="max-w-6xl mx-auto px-5 py-14 grid grid-cols-2 md:grid-cols-5 gap-8 text-sm">
    <div class="col-span-2 md:col-span-1">
      <div class="flex items-center gap-2 font-display text-lg text-paper">${LOGO.replace('width="28" height="28"', 'width="22" height="22"')} Rank<em class="text-pine-300">Viper</em></div>
      <p class="mt-3 leading-relaxed text-[13px]">Verified directory submissions, answer-first content, and AI visibility tracking — with proof for everything.</p>
    </div>
    <div>
      <div class="font-bold text-[10px] text-pine-100/40 uppercase tracking-[.18em]">Services</div>
      <div class="mt-3 space-y-2 text-[13px]">
        <a href="/on-page-seo/" class="block hover:text-paper">On-page SEO audit</a>
        <a href="/off-page-seo/" class="block hover:text-paper">Directory citations</a>
        <a href="/directories/" class="block hover:text-paper">The directory list</a>
        <a href="/content-autopilot/" class="block hover:text-paper">Content autopilot</a>
        <a href="/pricing/" class="block hover:text-paper">Pricing</a>
      </div>
    </div>
    <div>
      <div class="font-bold text-[10px] text-pine-100/40 uppercase tracking-[.18em]">Free tools</div>
      <div class="mt-3 space-y-2 text-[13px]">
        <a href="/tools/" class="block hover:text-paper">All 24 SEO tools</a>
        <a href="/visibility/" class="block hover:text-paper">AI visibility score</a>
        <a href="/tools/llms-gen/" class="block hover:text-paper">llms.txt generator</a>
        <a href="/tools/kw-cluster/" class="block hover:text-paper">Keyword clustering</a>
        <a href="/blog/" class="block hover:text-paper">Blog — SEO guides</a>
      </div>
    </div>
    <div>
      <div class="font-bold text-[10px] text-pine-100/40 uppercase tracking-[.18em]">Company</div>
      <div class="mt-3 space-y-2 text-[13px]">
        <a href="/contact/" class="block hover:text-paper">Contact us</a>
        <a href="/process/" class="block hover:text-paper">How we work</a>
        <a href="/proof/" class="block hover:text-paper">Live proof wall</a>
        <a href="/ai-stats/" class="block hover:text-paper">AI citation stats</a>
        <a href="/compare/" class="block hover:text-paper">vs the alternatives</a>
        <a href="/account" class="block hover:text-paper">My account</a>
      </div>
    </div>
    <div>
      <div class="font-bold text-[10px] text-pine-100/40 uppercase tracking-[.18em]">Legal</div>
      <div class="mt-3 space-y-2 text-[13px]">
        <a href="/privacy/" class="block hover:text-paper">Privacy policy</a>
        <a href="/terms/" class="block hover:text-paper">Terms of service</a>
        <a href="/refund/" class="block hover:text-paper">Refund policy</a>
      </div>
    </div>
  </div>
  <div class="border-t border-pine-100/10 py-5">
    <div class="max-w-6xl mx-auto px-5 flex flex-wrap items-center justify-between gap-3 text-xs text-pine-100/40">
      <span>© ${y} RankViper · rankviper.com</span>
      <span>The honest numbers: we report what really happened — including the misses.</span>
    </div>
  </div>
</footer>
</body></html>`;
}

// assemble a complete page
export function page({ title, desc, canonical, body, extraCss, extraHead, ctaText, ctaHref }) {
  return head({ title, desc, canonical, extraCss, extraHead }) + '\n' + nav({ ctaText, ctaHref }) + '\n' + body + '\n' + footer();
}
