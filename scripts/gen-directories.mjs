// Regenerates web/directories/index.html's listing sections from the REAL
// submission data — verified-directories.json (agent pool) + manual-targets.json
// (hand-worked ops list). Run after either list changes:
//   node scripts/gen-directories.mjs
// The count on the page must always equal the real submission pool.
import { readFileSync, writeFileSync } from 'fs';

const PAGE = 'web/directories/index.html';
const verified = JSON.parse(readFileSync('verified-directories.json', 'utf8'));
const manual = JSON.parse(readFileSync('manual-targets.json', 'utf8'));

const vd = new Set(verified.map(d => d.domain));
// only real, live, free-submission targets get listed — dead and paid-only
// entries (flagged by scripts/verify-targets.mjs) are excluded by design.
const extras = manual.filter(t => !vd.has(t.domain) && t.alive !== false && t.free !== false);
const total = verified.length + extras.length;

const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
const card = (name, domain, cat, tag) => `<a href="https://${domain}" target="_blank" rel="noopener" class="card px-4 py-3 flex items-center justify-between lift !no-underline">
    <span><b class="text-[13px]">${esc(name)}</b><span class="block text-[11px] text-ink-400">${esc(domain)} · ${esc(cat)}</span></span>
    <span class="pill bg-paper border hairline text-ink-500 text-[10px]">${tag || ''}</span>
  </a>`;

const section = (label, count, blurb, cards) => `
  <div class="label mt-14">${label} <span class="text-ink-400 font-normal">(${count})</span></div>
  <p class="mt-3 text-sm text-ink-500 max-w-2xl">${blurb}</p>
  <div class="mt-6 grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
${cards.join('\n')}
  </div>`;

const byTier = t => verified.filter(d => (d.tier || 3) === t).sort((a, b) => a.name.localeCompare(b.name));
const tierCards = t => byTier(t).map(d => card(d.name, d.domain, `DA ~${d.da || '—'} · ${d.category || 'directory'}`, t === 1 ? 'high-value' : ''));

const MANUAL_GROUPS = [
  ['citation', 'Hand-claimed citations', 'The platforms a human works by hand for Complete and Ecommerce Complete orders — Google Business, Yelp, Apple, review sites and data aggregators.'],
  ['niche', 'Niche + industry directories', 'Vertical directories matched to the business — home services, legal, real estate, health, ecommerce, marketplaces and pet industry.'],
  ['startup', 'Startup & SaaS platforms', 'Launch pads and software directories for product businesses.'],
  ['profile', 'Profile & UGC platforms', 'Owned profiles and content platforms that build the entity footprint.'],
  ['directory', 'General directories', 'Long-running general business directories still accepting submissions.'],
  ['guestpost', 'Guest-post targets', 'Real blogs accepting contributed articles — the pool our PR Placements service pitches.'],
];
const manualSections = MANUAL_GROUPS
  .map(([type, label, blurb]) => {
    const list = extras.filter(t => t.type === type).sort((a, b) => (b.da || 0) - (a.da || 0));
    return list.length ? section(label, list.length, blurb,
      list.map(t => card(t.name, t.domain, `DA ~${t.da || '—'}${t.niches?.length ? ' · ' + t.niches.join('/') : ''}`, t.type === 'guestpost' ? 'editorial' : ''))) : '';
  }).join('\n');

let html = readFileSync(PAGE, 'utf8');
// keep every headline count in sync with the real pool
const hw = extras.length;
html = html.replace(/The \d+ Directories We Submit To/g, `The ${total} Directories We Submit To`)
  .replace(/\d+ real platforms across three tiers/g, `${total} real platforms across three tiers`)
  .replace(/Our real set is <b>\d+ platforms<\/b> — \d+ probed by the submission agent plus \d+ hand-worked placements/,
    `Our real set is <b>${total} platforms</b> — ${verified.length} probed by the submission agent plus ${hw} hand-worked placements`);
const head = html.slice(0, html.indexOf('<div class="label mt-14">'));
const tail = html.slice(html.indexOf('</section>'));

const listing =
  section('Tier 1 — the corroboration layer', byTier(1).length,
    'The high-authority platforms AI engines and Google actually check: maps, review sites, business registries, app stores.', tierCards(1)) +
  section('Tier 2 — real audiences', byTier(2).length,
    'Established directories with real traffic and working submission paths.', tierCards(2)) +
  section('Tier 3 — niche reach', byTier(3).length,
    'Smaller directories and niche boards that round out the footprint.', tierCards(3)) +
  manualSections +
  `\n  <p class="mt-10 text-xs text-ink-400 max-w-2xl">DA ~ = approximate Moz Domain Authority — a third-party estimate that fluctuates monthly, shown so you can judge backlink quality yourself. Not a Google metric; we publish it because higher-authority domains pass stronger links.</p>`;

writeFileSync(PAGE, head + listing + '\n' + tail);
console.log(`regenerated: ${verified.length} verified (T1:${byTier(1).length} T2:${byTier(2).length} T3:${byTier(3).length}) + ${extras.length} hand-worked = ${total} total`);
