// scripts/build-tools.mjs — generate static SEO pages for every free tool into web/tools/.
// Run: node scripts/build-tools.mjs
import fs from 'node:fs';
import path from 'node:path';
import { TOOLS } from '../server/tools.mjs';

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
  return `<form id="tform" data-tool="${key}">${fields}${uaField}<button class="tgo" type="submit">Run free check</button></form>`;
};

const page = (key, t) => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(t.label)} — Free, No Sign-Up | RankViper</title>
<meta name="description" content="${esc(t.desc)} Free online tool — no account, no limits, instant results.">
<link rel="canonical" href="https://rankviper.com/tools/${key}/">
<style>
:root{--bg:#0b0f14;--card:#121922;--line:#1e2a38;--txt:#e6edf3;--mut:#8b98a9;--acc:#4da3ff;--ok:#3fb96c;--warn:#e0a03c;--err:#e05c5c}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--txt);font:15px/1.55 system-ui,-apple-system,sans-serif}
a{color:var(--acc);text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:860px;margin:0 auto;padding:0 20px}
nav{display:flex;align-items:center;gap:18px;padding:16px 0;border-bottom:1px solid var(--line)}
nav .logo{font-weight:800;font-size:18px;color:var(--txt)}
nav .sp{flex:1}
.hero{padding:44px 0 8px}
.hero h1{font-size:32px;margin:0 0 10px}
.hero p{color:var(--mut);font-size:17px;max-width:640px}
.free{display:inline-block;background:#123a24;color:var(--ok);font-size:12px;font-weight:700;padding:3px 10px;border-radius:20px;margin-bottom:14px}
form{margin:26px 0;display:flex;flex-direction:column;gap:12px}
.tin{background:var(--card);border:1px solid var(--line);color:var(--txt);border-radius:8px;padding:12px 14px;font:inherit;width:100%}
.tin:focus{outline:none;border-color:var(--acc)}
.chk{color:var(--mut);display:flex;gap:8px;align-items:center}
.tgo{background:var(--acc);color:#06121f;border:0;border-radius:8px;padding:13px 22px;font:inherit;font-weight:700;cursor:pointer}
.tgo:hover{filter:brightness(1.1)}
#out{margin:22px 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px 18px;margin:14px 0}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top;word-break:break-word}
th{color:var(--mut);font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.04em}
pre{background:#0a0e13;border:1px solid var(--line);border-radius:8px;padding:14px;overflow-x:auto;font-size:13px;position:relative}
.pill{display:inline-block;font-size:11px;font-weight:700;padding:2px 8px;border-radius:12px}
.pill.ok{background:#123a24;color:var(--ok)}.pill.bad{background:#3a1616;color:var(--err)}.pill.warn{background:#3a2c10;color:var(--warn)}
.copy{position:absolute;top:8px;right:8px;background:var(--line);color:var(--txt);border:0;border-radius:6px;padding:4px 10px;font-size:12px;cursor:pointer}
.csv{display:inline-block;margin:8px 0;background:var(--line);color:var(--txt);border:0;border-radius:6px;padding:8px 14px;font-size:13px;cursor:pointer}
.faq{margin:44px 0}.faq details{border-bottom:1px solid var(--line);padding:12px 0}
.faq summary{cursor:pointer;font-weight:600}
.faq p{color:var(--mut)}
.cta{background:linear-gradient(135deg,#12233a,#0f1a29);border:1px solid var(--line);border-radius:14px;padding:30px;margin:44px 0;text-align:center}
.cta h2{margin:0 0 8px}.cta p{color:var(--mut)}
.cta a.btn{display:inline-block;background:var(--acc);color:#06121f;font-weight:700;padding:12px 26px;border-radius:8px;margin-top:12px}
footer{border-top:1px solid var(--line);padding:22px 0;color:var(--mut);font-size:13px;margin-top:40px}
.spin{display:inline-block;width:16px;height:16px;border:2px solid var(--line);border-top-color:var(--acc);border-radius:50%;animation:sp 1s linear infinite}
@keyframes sp{to{transform:rotate(360deg)}}
.err{color:var(--err)}
.more{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px;margin:30px 0}
.more a{display:block;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;color:var(--txt)}
.more a small{display:block;color:var(--mut);margin-top:4px}
.more a:hover{border-color:var(--acc);text-decoration:none}
</style>
</head><body><div class="wrap">
<nav><a class="logo" href="https://rankviper.com">RankViper</a><a href="/tools/">All free tools</a><span class="sp"></span><a href="https://rankviper.com/#pricing">Get ranked everywhere</a></nav>
<div class="hero">
<span class="free">FREE — NO SIGN-UP</span>
<h1>${esc(t.label)}</h1>
<p>${esc(t.desc)}</p>
</div>
${formHtml(key, t)}
<div id="out"></div>
<div class="faq">
<h2>FAQ</h2>
<details><summary>Is this tool really free?</summary><p>Yes — no account, no trial, no usage cap beyond a light per-minute rate limit. Nothing you enter is stored.</p></details>
<details><summary>Can I use it on client sites?</summary><p>Yes. It fetches public pages the same way any browser or crawler does — nothing to install, nothing to verify.</p></details>
<details><summary>Who built this?</summary><p>RankViper — the platform that gets businesses listed, cited, and ranking in Google and AI search. These tools exist because people who need them eventually need the product.</p></details>
</div>
<div class="cta">
<h2>Want the whole SEO job done for you?</h2>
<p>RankViper submits your business to 150+ directories, writes content that ranks in Google and AI answers, and proves everything with screenshots.</p>
<a class="btn" href="https://rankviper.com/#pricing">See plans</a>
</div>
<h3>More free tools</h3>
<div class="more">${Object.entries(TOOLS).filter(([k]) => k !== key).slice(0, 6).map(([k, x]) => `<a href="/tools/${k}/"><b>${esc(x.label)}</b><small>${esc(x.desc.slice(0, 70))}…</small></a>`).join('')}</div>
<footer>© 2026 RankViper — <a href="https://rankviper.com">rankviper.com</a> · <a href="/tools/">all free tools</a></footer>
</div>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'WebApplication', name: t.label,
  description: t.desc, url: `https://rankviper.com/tools/${key}/`,
  applicationCategory: 'SEO Tool', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
})}</script>
<script src="/tools/tool.js"></script>
</body></html>`;

// tool index page
const index = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${Object.keys(TOOLS).length} Free SEO Tools — No Sign-Up, No Limits | RankViper</title>
<meta name="description" content="Free SEO tools that work on any URL: robots.txt tester, redirect checker, meta tag checker, keyword clustering, schema validator, and more. No account needed.">
<link rel="canonical" href="https://rankviper.com/tools/">
<style>
:root{--bg:#0b0f14;--card:#121922;--line:#1e2a38;--txt:#e6edf3;--mut:#8b98a9;--acc:#4da3ff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--txt);font:15px/1.55 system-ui,-apple-system,sans-serif}
a{color:var(--acc);text-decoration:none}
.wrap{max-width:960px;margin:0 auto;padding:0 20px}
nav{display:flex;align-items:center;gap:18px;padding:16px 0;border-bottom:1px solid var(--line)}
nav .logo{font-weight:800;font-size:18px;color:var(--txt)}
h1{font-size:34px;margin:40px 0 8px}
.sub{color:var(--mut);font-size:17px;max-width:640px;margin-bottom:36px}
h2{font-size:20px;margin:34px 0 14px;color:var(--mut);text-transform:uppercase;letter-spacing:.06em;font-size:14px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px}
.grid a{display:block;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px 18px;color:var(--txt)}
.grid a:hover{border-color:var(--acc)}
.grid a b{display:block;margin-bottom:5px}
.grid a small{color:var(--mut);line-height:1.45;display:block}
.tag{font-size:10px;background:#1a2f4a;color:var(--acc);padding:2px 7px;border-radius:10px;font-weight:700;vertical-align:middle;margin-left:6px}
footer{border-top:1px solid var(--line);padding:22px 0;color:var(--mut);font-size:13px;margin-top:50px}
</style>
</head><body><div class="wrap">
<nav><a class="logo" href="https://rankviper.com">RankViper</a><span style="flex:1"></span><a href="https://rankviper.com/#pricing">Get ranked everywhere</a></nav>
<h1>${Object.keys(TOOLS).length} free SEO tools</h1>
<p class="sub">Enter a URL and get the answer. Every tool works on a live page, most work on a whole list of them, and none of them ask for an account.</p>
${Object.entries(CATS).map(([cat, label]) => `<h2>${label}</h2><div class="grid">${Object.entries(TOOLS).filter(([, t]) => t.cat === cat).map(([k, t]) => `<a href="/tools/${k}/"><b>${esc(t.label)}${t.ai ? '<span class="tag">AI</span>' : ''}</b><small>${esc(t.desc)}</small></a>`).join('')}</div>`).join('')}
<footer>© 2026 RankViper — <a href="https://rankviper.com">rankviper.com</a></footer>
</div></body></html>`;

fs.writeFileSync(path.join(OUT, 'index.html'), index);
for (const [key, t] of Object.entries(TOOLS)) {
  const dir = path.join(OUT, key);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), page(key, t));
}
console.log(`built index + ${Object.keys(TOOLS).length} tool pages in web/tools/`);
