// scripts/build-proof.mjs — /proof/ wall: anonymized recent verified listings.
// Data comes from GET /api/proof-wall at view time; this page is the shell.
import { writeFileSync, mkdirSync } from 'fs';
import { page } from './lib/shell.mjs';

const body = `
<section class="py-16">
  <div class="max-w-6xl mx-auto px-5">
    <div class="label">Live proof</div>
    <h1 class="mt-4 text-3xl md:text-[44px] font-medium tracking-tight leading-[1.08]">Real submissions.<br><em class="text-pine-600">Real screenshots.</em></h1>
    <p class="mt-5 text-ink-500 max-w-2xl text-[15px] leading-relaxed">The most recent verified placements across all customer runs — anonymized. Every card is an actual screenshot our system captured at submit or verify time. This is the same proof every customer gets on their private dashboard.</p>
    <div id="wallStats" class="mt-8 flex flex-wrap gap-x-8 gap-y-2 text-[13px] text-ink-500"></div>
    <div id="wall" class="mt-10 grid sm:grid-cols-2 lg:grid-cols-3 gap-5"></div>
    <div id="wallEmpty" class="hidden mt-12 card p-10 text-center text-ink-500 text-sm">Proof collects as runs complete — check back shortly.</div>
  </div>
</section>
<script>
fetch('/api/proof-wall').then(r=>r.json()).then(({items, stats}) => {
  const wall = document.getElementById('wall');
  if (!items || !items.length) { document.getElementById('wallEmpty').classList.remove('hidden'); return; }
  if (stats) document.getElementById('wallStats').innerHTML =
    \`<span><b class="text-ink-900 font-display">\${(stats.verified||0).toLocaleString()}</b> listings verified live</span>
     <span><b class="text-ink-900 font-display">\${(stats.screenshots||0).toLocaleString()}</b> screenshots captured</span>
     <span><b class="text-ink-900 font-display">\${(stats.dofollow||0).toLocaleString()}</b> dofollow links confirmed</span>\`;
  const LBL = { live:'live ✓', link_posted:'posted', 'email-confirmed':'verified' };
  const TIER = { 1:'tier 1', 2:'tier 2', 3:'tier 3' };
  wall.innerHTML = items.map(i => \`
    <figure class="card overflow-hidden lift">
      <a href="\${i.shot}" target="_blank" rel="noopener" class="block"><img src="\${i.shot}" alt="\${i.directory} submission proof" loading="lazy" class="w-full aspect-[4/3] object-cover object-top border-b hairline"></a>
      <figcaption class="p-3.5 flex items-center justify-between">
        <div><div class="font-semibold text-[13px]">\${i.directory}</div>
        <div class="text-[11px] text-ink-400">\${i.domain||''}\${i.tier ? ' · '+TIER[i.tier] : ''}</div></div>
        <div class="text-right"><span class="pill bg-pine-100 text-pine-700 font-bold">\${LBL[i.status]||i.status}</span>\${i.dofollow?' <span class="pill bg-teal-100 text-teal-800 text-[10px]">dofollow</span>':''}<div class="text-[10px] text-ink-400 mt-1">\${new Date(i.at).toLocaleDateString()}</div></div>
      </figcaption>
    </figure>\`).join('');
}).catch(() => { document.getElementById('wallEmpty').classList.remove('hidden'); });
</script>`;

const html = page({
  title: 'Proof — Real Verified Submissions | RankViper',
  desc: 'Real directory submission screenshots from recent customer runs — anonymized. Every claim RankViper makes comes with proof like this.',
  canonical: 'https://rankviper.com/proof/',
  body,
  ctaText: 'Check my site free', ctaHref: '/',
});
mkdirSync('web/proof', { recursive: true });
writeFileSync('web/proof/index.html', html);
console.log('built /proof/');
