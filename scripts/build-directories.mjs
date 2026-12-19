// scripts/build-directories.mjs — /directories/ : the real list we submit to.
// Transparency is the pitch — competitors pad counts, we publish the actual
// curated set with tier and type. Regenerate after directories.json changes.
import { writeFileSync, mkdirSync } from 'fs';
import { page } from './lib/shell.mjs';
import dirs from '../directories.json' with { type: 'json' };

const real = dirs.filter(d => d.name && d.tier);
const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
const TIER = {
  1: ['Tier 1 — the corroboration layer', 'The high-authority platforms AI engines and Google actually check: maps, review sites, business registries, app stores.'],
  2: ['Tier 2 — real audiences', 'Established directories with genuine traffic and editorial review.'],
  3: ['Tier 3 — niche reach', 'Smaller, niche, or newer directories that round out a natural footprint.'],
};
const FIT = { high: 'high-value', mid: 'solid', low: 'niche' };

const sections = [1, 2, 3].map(t => {
  const list = real.filter(d => d.tier === t);
  return `<div class="label mt-14">${TIER[t][0]} <span class="text-ink-400 font-normal">(${list.length})</span></div>
  <p class="mt-3 text-sm text-ink-500 max-w-2xl">${TIER[t][1]}</p>
  <div class="mt-6 grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
  ${list.map(d => `<a href="https://${esc(d.domain)}" target="_blank" rel="noopener" class="card px-4 py-3 flex items-center justify-between lift !no-underline">
    <span><b class="text-[13px]">${esc(d.name)}</b><span class="block text-[11px] text-ink-400">${esc(d.domain)} · ${esc(d.category || 'directory')}</span></span>
    <span class="pill bg-paper border hairline text-ink-500 text-[10px]">${FIT[d.fit] || ''}</span>
  </a>`).join('')}
  </div>`;
}).join('\n');

const body = `
<section class="py-16">
  <div class="max-w-6xl mx-auto px-5">
    <div class="label">The actual list</div>
    <h1 class="mt-4 text-3xl md:text-[44px] font-medium tracking-tight leading-[1.08]">Every directory we submit to.<br><em class="text-pine-600">Published, not padded.</em></h1>
    <p class="mt-5 text-ink-500 max-w-2xl text-[15px] leading-relaxed">Competitors quote 1,200 directories and fill the gap with dead sites and spam networks. Our vetted set is ${real.length} platforms — each one probed for a live submission path before it earns a place. Paid-only walls and broken forms are excluded by design and reported honestly when found.</p>
    <p class="mt-3 text-ink-400 text-[13px] max-w-2xl">Your plan's count draws from this list, matched to your business type and country. Every accepted submission comes with a screenshot on your dashboard.</p>
    ${sections}
  </div>
</section>`;

const html = page({
  title: `The ${real.length} Directories We Submit To — Full List | RankViper`,
  desc: `The real, published directory list behind RankViper submissions — ${real.length} probed platforms in three tiers, matched to your business type. No padded counts.`,
  canonical: 'https://rankviper.com/directories/',
  body,
  ctaText: 'Check my site free', ctaHref: '/',
});
mkdirSync('web/directories', { recursive: true });
writeFileSync('web/directories/index.html', html);
console.log(`built /directories/ — ${real.length} entries`);
