// scripts/build-ai-stats.mjs — /ai-stats/: public "state of AI citations" page.
// Live aggregates served by GET /api/ai-stats (anonymized geo_check rollups).
import { writeFileSync, mkdirSync, readFileSync } from 'fs';
import { page } from './lib/shell.mjs';

const today = new Date().toISOString().slice(0, 10);

const body = `
<section class="py-16">
  <div class="max-w-6xl mx-auto px-5">
    <div class="label">Live data</div>
    <h1 class="mt-4 text-3xl md:text-[44px] font-medium tracking-tight leading-[1.08]">The state of <em class="text-pine-600">AI citations.</em></h1>
    <p class="mt-5 text-ink-500 max-w-2xl text-[15px] leading-relaxed">Aggregate, anonymized numbers from every AI citation check we've run — real questions asked of real answer engines, on behalf of real sites. No survey data, no estimates.</p>

    <div id="statCards" class="mt-10 grid sm:grid-cols-2 lg:grid-cols-4 gap-4"></div>
    <div id="engines" class="mt-8 card p-6"></div>
    <div id="compet" class="mt-6 card p-6 hidden"></div>
    <div id="empty" class="hidden mt-12 card p-10 text-center text-ink-500 text-sm">Numbers collect as checks run — check back shortly.</div>

    <div class="mt-8 text-[11px] text-ink-400 leading-relaxed max-w-2xl">
      Methodology: each check asks answer engines ~10 buyer-style questions about a tracked site
      ("who offers…", "is X legit", "best alternatives to X"…) across ChatGPT, Gemini and Perplexity
      where available. A "mention" means the engine named the site or cited its domain in the answer.
      Counts are aggregates across all tracked orders — no customer is identifiable.
    </div>
  </div>
</section>
<script>
fetch('/api/ai-stats').then(r=>r.json()).then(s => {
  if (!s.checksRun) { document.getElementById('empty').classList.remove('hidden'); return; }
  const card = (big, small) => '<div class="card p-5"><div class="font-display text-3xl font-bold">' + big + '</div><div class="text-[11px] text-ink-400 uppercase tracking-wider mt-1">' + small + '</div></div>';
  document.getElementById('statCards').innerHTML =
    card(s.checksRun.toLocaleString(), 'citation checks run') +
    card(s.probes.toLocaleString(), 'engine answers evaluated') +
    card(s.sitesTracked.toLocaleString(), 'sites tracked') +
    card(s.mentionRate + '%', 'answers that name the client');
  const rows = Object.entries(s.engines || {}).map(([k,v]) =>
    '<div class="flex items-center gap-3 py-1.5"><span class="w-24 text-[12px] font-semibold capitalize">' + k + '</span><div class="flex-1 h-2 bg-stone-100 rounded"><div class="h-2 bg-brand-500 rounded" style="width:' + v + '%"></div></div><b class="text-[12px] w-10 text-right">' + v + '%</b></div>').join('');
  document.getElementById('engines').innerHTML =
    '<div class="text-xs text-ink-400 uppercase tracking-wider font-bold">Mention rate by engine</div>' +
    '<div class="mt-3">' + rows + '</div>' +
    '<div class="mt-2 text-[11px] text-ink-400">share of that engine\\'s answers that name the tracked client site</div>';
  if (s.benchmarkedChecks) document.getElementById('compet').outerHTML =
    '<div class="mt-6 card p-6"><div class="text-xs text-ink-400 uppercase tracking-wider font-bold">Share of voice</div>' +
    '<div class="mt-2 text-2xl font-display font-bold">' + s.competitorOutranks + '% <span class="text-sm font-normal text-ink-500">of competitor-tracked checks had a rival named more often than the client</span></div>' +
    '<div class="mt-1 text-[11px] text-ink-400">across ' + s.benchmarkedChecks + ' checks where the client set rival domains — closing this gap is the product\\'s whole job</div></div>';
}).catch(() => { document.getElementById('empty').classList.remove('hidden'); });
</script>`;

const html = page({
  title: 'The State of AI Citations — Live Data | RankViper',
  desc: 'Aggregate, anonymized numbers from every AI citation check RankViper has run — mention rates by engine, share-of-voice benchmarks, real answers not surveys.',
  canonical: 'https://rankviper.com/ai-stats/',
  body,
  ctaText: 'Check my site free', ctaHref: '/',
});
mkdirSync('web/ai-stats', { recursive: true });
writeFileSync('web/ai-stats/index.html', html);
console.log('built /ai-stats/');

// sitemap entry
let sm = readFileSync('web/sitemap.xml', 'utf8');
if (!sm.includes('/ai-stats/')) {
  sm = sm.replace('<url><loc>https://rankviper.com/proof/</loc>',
    `<url><loc>https://rankviper.com/ai-stats/</loc><lastmod>${today}</lastmod><priority>0.6</priority></url>\n  <url><loc>https://rankviper.com/proof/</loc>`);
  writeFileSync('web/sitemap.xml', sm);
  console.log('sitemap: +/ai-stats/');
}
