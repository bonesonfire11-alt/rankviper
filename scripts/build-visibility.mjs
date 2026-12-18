// scripts/build-visibility.mjs — the AI visibility checker page in the shared shell.
import fs from 'node:fs';
import path from 'node:path';
import { head, nav, footer } from './lib/shell.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');
const OUT = path.join(ROOT, 'web', 'visibility');
fs.mkdirSync(OUT, { recursive: true });

const css = `
  .gauge-card{padding:34px;text-align:center;margin:24px 0}
  .gauge{position:relative;width:150px;height:150px;margin:0 auto 16px}
  .gauge svg{transform:rotate(-90deg)}
  .gauge .num{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center}
  .gauge .num b{font-size:42px;font-family:Fraunces}
  .gauge .num small{color:var(--mut)}
  .chk{display:flex;gap:14px;padding:16px 18px;margin:10px 0;align-items:flex-start}
  .chk .ic{width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:14px;flex-shrink:0;margin-top:2px}
  .chk.pass .ic{background:#d8ebe0;color:#0e4f38}
  .chk.fail .ic{background:#f6e4e0;color:#a63a2b}
  .chk.partial .ic{background:#f5ecd7;color:#8a5c10}
  .chk .bd{flex:1}
  .chk .bd b{display:block;margin-bottom:3px;font-size:15px}
  .chk .dt{color:var(--mut);font-size:14px}
  .chk .fx{color:#136545;font-size:13px;margin-top:6px;font-weight:500}
  .ai-answer{background:#edf5f0;border-left:3px solid #136545;padding:14px 16px;margin:10px 0;border-radius:0 10px 10px 0;font-size:14px;color:#3a463f}
  .ai-answer>b{color:#0e4f38;display:block;margin-bottom:6px;font-size:12px;text-transform:uppercase;letter-spacing:.05em}
  .verr{color:#a63a2b;background:#fffefb;border:1px solid #e8e2d5;border-radius:10px;padding:16px;margin:20px 0}
`;

const body = `
<main class="max-w-6xl mx-auto px-5 py-20">
  <div class="text-center max-w-3xl mx-auto">
    <span class="pill bg-pine-100 text-pine-700">FREE — LIVE PROBE</span>
    <h1 class="mt-4 text-3xl md:text-[44px] font-medium tracking-tight leading-[1.08]">Does AI search even know<br><em class="text-pine-600">your business exists?</em></h1>
    <p class="mt-4 text-ink-500 text-[16px] max-w-xl mx-auto leading-relaxed">ChatGPT, Perplexity and Gemini answer your buyers' questions. This free check probes what each of them actually says about you — live, with real citations.</p>
    <form class="flex gap-2.5 max-w-lg mx-auto mt-8" id="vf">
      <input class="tin flex-1" id="vurl" type="text" placeholder="yourdomain.com" autocomplete="off">
      <button class="btn px-6 py-3 text-sm whitespace-nowrap" type="submit">Check free</button>
    </form>
    <div class="mt-3 text-xs text-ink-400">probes all three engines live — takes ~20-40 seconds</div>
    <div class="flex justify-center gap-7 mt-7 flex-wrap text-ink-400 font-semibold text-sm">
      <span>ChatGPT</span><span>Perplexity</span><span>Gemini</span>
    </div>
  </div>
  <div class="max-w-3xl mx-auto">
  <div id="out"></div>
  <div class="card mt-12 p-8 text-center !border-pine-200 bg-pine-50">
    <h2 class="text-2xl tracking-tight">Invisible is fixable.</h2>
    <p class="mt-2.5 text-ink-500 text-sm max-w-md mx-auto">RankViper gets your business listed in the directories AI engines trust, publishes answer-first content they can cite, and tracks your AI visibility every week — with proof in your dashboard.</p>
    <a class="btn px-7 py-3 text-sm mt-5" href="/pricing/">See how it works</a>
  </div>
  </div>
</main>
<script>
const f = document.getElementById('vf'), out = document.getElementById('out');
const esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
f.addEventListener('submit', async e => {
  e.preventDefault();
  const url = document.getElementById('vurl').value.trim();
  if (!url) return;
  out.innerHTML = '<div class="card gauge-card"><span class="spin" style="width:20px;height:20px;display:inline-block;vertical-align:middle;margin-right:10px"></span><span class="text-ink-500 text-sm">probing AI crawlers, schema, knowledge graph + all three answer engines live… ~30s</span></div>';
  try {
    const r = await fetch('/api/visibility', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'check failed');
    render(d);
  } catch (err) { out.innerHTML = '<div class="verr">' + esc(err.message) + '</div>'; }
});
function render(d) {
  const color = d.score >= 75 ? '#136545' : d.score >= 45 ? '#b57614' : '#a63a2b';
  const circ = 2 * Math.PI * 62;
  let h = '<div class="card gauge-card">'
    + '<div class="gauge"><svg width="150" height="150"><circle cx="75" cy="75" r="62" stroke="#e8e2d5" stroke-width="11" fill="none"/><circle cx="75" cy="75" r="62" stroke="' + color + '" stroke-width="11" fill="none" stroke-dasharray="' + circ + '" stroke-dashoffset="' + circ * (1 - d.score / 100) + '" stroke-linecap="round"/></svg>'
    + '<div class="num"><b>' + d.score + '</b><small>/ 100</small></div></div>'
    + '<div class="font-semibold text-[17px]">' + esc(d.grade) + '</div>'
    + '<div style="color:var(--mut);margin-top:6px;font-size:14px">' + esc(d.domain) + '</div></div>';
  for (const c of d.checks) {
    const cls = c.pass === true ? 'pass' : c.pass === 'partial' ? 'partial' : c.pass === false ? 'fail' : 'partial';
    const ic = c.pass === true ? '✓' : c.pass === false ? '✗' : '~';
    h += '<div class="card chk ' + cls + '"><div class="ic">' + ic + '</div><div class="bd"><b>' + esc(c.name) + '</b><div class="dt">' + esc(c.detail) + '</div>';
    if (c.pass !== true && c.fix) h += '<div class="fx">→ ' + esc(c.fix) + '</div>';
    if (c.engines) {
      const rows = Object.entries(c.engines).map(([eng, v]) => {
        const label = { chatgpt: 'ChatGPT', gemini: 'Gemini', perplexity: 'Perplexity' }[eng] || eng;
        const state = !v.probed ? '<span style="color:var(--mut)">probe unavailable</span>'
          : v.cited ? '<span style="color:#0e4f38;font-weight:700">✓ cites your site directly</span>'
          : v.named ? '<span style="color:#8a5c10">~ knows you, but cites other sites about you</span>'
          : '<span style="color:#a63a2b">✗ no information about your brand</span>';
        const excerpt = v.probed && v.excerpt ? '<div style="margin-top:6px;font-size:12.5px;color:var(--mut);line-height:1.55">' + esc(v.excerpt.slice(0, 260)) + '…</div>' : '';
        return '<div style="padding:10px 0;border-top:1px solid #e8e2d5"><b style="font-size:13.5px">' + label + '</b> — ' + state + excerpt + '</div>';
      }).join('');
      h += '<div class="ai-answer"><b>What each AI engine actually answers — live probe</b>' + rows + (c.citations && c.citations.length ? '<div style="margin-top:8px;font-size:12px;color:var(--mut)">sources cited: ' + c.citations.slice(0,4).map(u => esc(u)).join('<br>') + '</div>' : '') + '</div>';
    }
    h += '</div></div>';
  }
  h += '<div class="card mt-8 p-8 text-center !border-pine-200 bg-pine-50"><h2 class="text-2xl tracking-tight">Close these gaps automatically</h2><p class="mt-2.5 text-ink-500 text-sm max-w-md mx-auto">Directories, schema, llms.txt, Wikidata, answer-first content, weekly AI tracking — one dashboard, one plan.</p><a class="btn px-7 py-3 text-sm mt-5" href="/pricing/">Get visible everywhere</a></div>';
  out.innerHTML = h;
  out.scrollIntoView({ behavior: 'smooth' });
}
</script>`;

const html = head({
  title: 'AI Visibility Score — Is ChatGPT Citing Your Website? Free Check | RankViper',
  desc: 'Free AI visibility check: what do ChatGPT, Perplexity and Gemini actually answer about your brand? Live multi-engine probe with real citations. No signup.',
  canonical: 'https://rankviper.com/visibility/',
  extraCss: css,
}) + '\n' + nav() + '\n' + body + '\n' + footer();

fs.writeFileSync(path.join(OUT, 'index.html'), html);
console.log('visibility page built');
