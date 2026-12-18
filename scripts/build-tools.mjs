// scripts/build-tools.mjs — generate static SEO pages for every free tool into web/tools/.
// All pages use the shared site shell — same branding, buttons, nav, footer as the homepage.
// Run: node scripts/build-tools.mjs
import fs from 'node:fs';
import path from 'node:path';
import { TOOLS } from '../server/tools.mjs';
import { page as shellPage, head, nav, footer } from './lib/shell.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');
const OUT = path.join(ROOT, 'web', 'tools');
fs.mkdirSync(OUT, { recursive: true });

const CATS = {
  technical: 'Technical SEO',
  onpage: 'On-page SEO',
  content: 'Content analysis',
  schema: 'Structured data',
  keyword: 'Keyword research (AI)',
};

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const formHtml = (key, t) => {
  const inp = t.input;
  let fields = '';
  if (inp === 'url') fields = `<input class="tin" id="f-url" type="text" placeholder="${esc(t.placeholder || 'example.com or full URL')}" required>`;
  else if (inp === 'urls') fields = `<textarea class="tin" id="f-urls" rows="5" placeholder="one URL per line, up to 100" required></textarea>`;
  else if (inp === 'text') fields = `<input class="tin" id="f-text" type="text" placeholder="${esc(t.placeholder || 'type here')}" required>`;
  else if (inp === 'textlist') fields = `<textarea class="tin" id="f-textlist" rows="7" placeholder="one per line" required></textarea>`;
  else if (inp === 'url-or-text') fields = `<input class="tin" id="f-url" type="text" placeholder="URL (or paste text below instead)"><textarea class="tin" id="f-text" rows="5" placeholder="…or paste text here"></textarea>`;
  else if (inp === 'url-plus-keyword') fields = `<input class="tin" id="f-url" type="text" placeholder="page URL"><input class="tin" id="f-keyword" type="text" placeholder="target keyword (optional)">`;
  else if (inp === 'gen') fields = `
    <input class="tin" id="f-sitemap" type="text" placeholder="sitemap URL, e.g. example.com/sitemap.xml">
    <label class="chk"><input type="checkbox" id="f-blockai"> Block AI crawlers (GPTBot, ClaudeBot, PerplexityBot…)</label>
    <label class="chk"><input type="checkbox" id="f-blockall"> Block everything (staging sites)</label>
    <textarea class="tin" id="f-extra" rows="3" placeholder="extra rules, one per line (optional)&#10;User-agent: *&#10;Disallow: /admin"></textarea>`;
  else if (inp === 'schema') fields = `
    <select class="tin" id="f-type">
      <option value="faq">FAQ page</option><option value="article">Article</option><option value="product">Product</option>
      <option value="localbusiness">Local business</option><option value="organization">Organization</option><option value="howto">How-to</option>
    </select>
    <textarea class="tin" id="f-data" rows="7" placeholder='fields as JSON, e.g. {"name":"Acme Plumbing","url":"https://acme.com","phone":"+1…","street":"…","city":"…"}'></textarea>`;
  const uaField = t.extra === 'ua' ? `<input class="tin" id="f-ua" type="text" placeholder="user-agent to test (default: googlebot)">` : '';
  return `<form id="tform" data-tool="${key}" class="flex flex-col gap-3 mt-7">${fields}${uaField}<button class="btn px-7 py-3.5 text-sm self-start" type="submit">Run free check</button></form>`;
};

const toolCss = `
  .tin{margin-bottom:0}
  #out{margin:26px 0}
  #out .card{padding:16px 18px;margin:14px 0;font-size:14px}
  #out a{color:#136545;font-weight:500}
  #out .err{color:#a63a2b}
  details{border-bottom:1px solid #e8e2d5;padding:14px 0}
  details summary{font-weight:600;font-size:[15px];display:flex;justify-content:space-between;align-items:center}
  details summary:after{content:'+';font-size:20px;color:#0e4f38;font-family:Inter}
  details[open] summary:after{transform:rotate(45deg)}
  details p{color:#67726a;font-size:14px;line-height:1.65;margin-top:8px}
`;

const page = (key, t) => {
  const body = `
<main class="max-w-6xl mx-auto px-5 py-20">
  <div class="max-w-3xl">
  <span class="pill bg-pine-100 text-pine-700">FREE — NO SIGN-UP</span>
  <h1 class="mt-4 text-3xl md:text-[40px] font-medium tracking-tight leading-[1.08]">${esc(t.label)}</h1>
  <p class="mt-3 text-ink-500 text-[16px] leading-relaxed max-w-xl">${esc(t.desc)}</p>
  ${formHtml(key, t)}
  <div id="out"></div>

  <div class="mt-14">
    <div class="label">FAQ</div>
    <div class="mt-4">
      <details><summary>Is this tool really free?</summary><p>Yes — no account, no trial, no usage cap beyond a light per-minute rate limit. Nothing you enter is stored.</p></details>
      <details><summary>Can I use it on client sites?</summary><p>Yes. It fetches public pages the same way any browser or crawler does — nothing to install, nothing to verify.</p></details>
      <details><summary>Who built this?</summary><p>RankViper — the platform that gets businesses listed, cited, and ranking in Google and AI search. These tools exist because people who need them eventually need the product.</p></details>
    </div>
  </div>

  <div class="card mt-12 p-8 text-center !border-pine-200 bg-pine-50">
    <h2 class="text-2xl tracking-tight">Want the whole SEO job done for you?</h2>
    <p class="mt-2.5 text-ink-500 text-sm max-w-md mx-auto">RankViper submits your business to ~150 verified directories, writes content that ranks in Google and AI answers, and proves everything with screenshots.</p>
    <a class="btn px-7 py-3 text-sm mt-5" href="/pricing/">See plans</a>
  </div>

  <h3 class="mt-12 font-display text-lg">More free tools</h3>
  <div class="grid sm:grid-cols-2 gap-3 mt-4 mb-14">${Object.entries(TOOLS).filter(([k]) => k !== key).slice(0, 6).map(([k, x]) => `<a class="card lift p-4 block" href="/tools/${k}/"><b class="text-sm">${esc(x.label)}</b><div class="text-xs text-ink-400 mt-1">${esc(x.desc.slice(0, 70))}…</div></a>`).join('')}</div>
  </div>
</main>
<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org', '@type': 'WebApplication', name: t.label,
    description: t.desc, url: `https://rankviper.com/tools/${key}/`,
    applicationCategory: 'SEO Tool', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  })}</script>
<script src="/tools/tool.js"></script>`;

  return head({
    title: `${esc(t.label)} — Free, No Sign-Up | RankViper`,
    desc: `${esc(t.desc)} Free online tool — no account, no limits, instant results.`,
    canonical: `https://rankviper.com/tools/${key}/`,
    extraCss: toolCss,
  }) + '\n' + nav() + '\n' + body + '\n' + footer();
};

// tool index page
const indexBody = `
<main class="max-w-6xl mx-auto px-5 py-20">
  <div class="label">Free tools</div>
  <h1 class="mt-4 text-3xl md:text-[44px] font-medium tracking-tight leading-[1.08]">${Object.keys(TOOLS).length} free SEO tools.<br><em class="text-pine-600">No sign-up, no limits.</em></h1>
  <p class="mt-4 text-ink-500 max-w-xl text-[16px] leading-relaxed">Enter a URL and get the answer. Every tool works on a live page, most work on a whole list of them, and none of them ask for an account.</p>
  ${Object.entries(CATS).map(([cat, label]) => `
  <div class="mt-12">
    <div class="label">${label}</div>
    <div class="mt-5 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">${Object.entries(TOOLS).filter(([, t]) => t.cat === cat).map(([k, t]) => `
      <a class="card lift p-5 block" href="/tools/${k}/">
        <b class="text-[15px]">${esc(t.label)}${t.ai ? '<span class="pill bg-pine-100 text-pine-700 ml-2">AI</span>' : ''}</b>
        <div class="text-[13px] text-ink-500 mt-1.5 leading-relaxed">${esc(t.desc)}</div>
      </a>`).join('')}
    </div>
  </div>`).join('')}
  <div class="card mt-14 mb-10 p-8 text-center !border-pine-200 bg-pine-50">
    <h2 class="text-2xl tracking-tight">These tools are the free taste.</h2>
    <p class="mt-2.5 text-ink-500 text-sm max-w-md mx-auto">The product does the whole job: verified directory citations, answer-first content on autopilot, and weekly tracking of what AI engines say about you.</p>
    <a class="btn px-7 py-3 text-sm mt-5" href="/pricing/">See plans</a>
  </div>
</main>`;

const index = head({
  title: `${Object.keys(TOOLS).length} Free SEO Tools — No Sign-Up, No Limits | RankViper`,
  desc: 'Free SEO tools that work on any URL: robots.txt tester, redirect checker, meta tag checker, keyword clustering, schema validator, and more. No account needed.',
  canonical: 'https://rankviper.com/tools/',
}) + '\n' + nav() + '\n' + indexBody + '\n' + footer();

fs.writeFileSync(path.join(OUT, 'index.html'), index);
for (const [key, t] of Object.entries(TOOLS)) {
  const dir = path.join(OUT, key);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), page(key, t));
}
console.log(`built index + ${Object.keys(TOOLS).length} tool pages in web/tools/`);
