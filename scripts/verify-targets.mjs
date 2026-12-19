// scripts/verify-targets.mjs — pass 2: for every ALIVE target, fetch the submit
// page and classify it:
//   free      — reachable page with a submission path (form / signup / write link), no paywall
//   paid      — submission gated behind payment ("submission fee", pricing-wall, $)
//   gated     — alive but editorial application only (write-for-us with review gate)
//   dead      — unreachable (carried from pass 1)
// Output: data/target-health.json (merged) + `alive`/`free`/`lane` fields back
// into manual-targets.json. Run after the alive probe: node scripts/verify-targets.mjs
import { readFileSync, writeFileSync } from 'fs';

const MT = JSON.parse(readFileSync('manual-targets.json', 'utf8'));
const VD = JSON.parse(readFileSync('verified-directories.json', 'utf8'));
const H = JSON.parse(readFileSync('data/target-health.json', 'utf8')).targets;

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', Accept: 'text/html' };
const PAID_RE = /(submission fee|listing fee|review fee|payment required|paid listing|paid submission|sponsored listing|plans? (start|from) at? ?\$|\$\d{2,3}[/.]?(00)?\s*(per|\/|one[- ]time|submission|listing)|credit card required)/i;
const FREE_HINT_RE = /(free (listing|submission|basic plan)|no cost|submit (your )?(site|url|listing|article|guest post)|add (your )?(site|url|business|listing)|write for us|contribute|sign ?up|register|create (an? )?account|get listed|claim (your )?(listing|profile))/i;
const FORM_RE = /<form[\s>]|<input[^>]+type=["']?(text|email|url)|wp-json|\/api\//i;

const seen = new Map();
for (const t of MT) seen.set(t.domain, t);
for (const d of VD) if (!seen.has(d.domain)) seen.set(d.domain, { name: d.name, domain: d.domain, submit: d.submitUrl, type: d.category || 'directory', requires: d.requires, src: 'verified' });

async function classify(t) {
  const h = H[t.domain];
  const notePaid = /paid|fee|costs?|\\\$/.test(t.note || '');
  if (t.requires?.paidTiers === true) return { lane: 'paid', free: false };
  let code = h?.code;
  try {
    const r = await fetch(t.submit || `https://${t.domain}`, { headers: UA, signal: AbortSignal.timeout(9000), redirect: 'follow' });
    code = r.status;
    const html = (await r.text()).slice(0, 400000);
    const paid = PAID_RE.test(html);
    const freeHint = FREE_HINT_RE.test(html);
    const form = FORM_RE.test(html);
    if (paid && !freeHint) return { lane: 'paid', free: false };
    if (t.type === 'guestpost' && !t.self) return { lane: 'pitch', free: !notePaid };
    if (freeHint || form || t.self) return { lane: 'free', free: true };
    return { lane: 'free', free: !notePaid };
  } catch (e) {
    // network failure: DNS/ENOTFOUND = truly dead; reset/timeout/403 = bot-walled (alive to browsers)
    const msg = String(e?.cause?.code || e?.message || '');
    const trulyDead = code === 404 || code === 410 || /ENOTFOUND|ENODATA|NXDOMAIN/i.test(msg);
    if (h?.alive || !trulyDead) {
      // alive (or bot-blocked) — freeness from curated note/paid flags
      if (t.type === 'guestpost' && !t.self) return { lane: 'pitch', free: !notePaid };
      return { lane: 'free', free: !notePaid };
    }
    return { lane: 'dead', free: false };
  }
}

const list = [...seen.values()];
let i = 0;
async function worker() {
  while (i < list.length) {
    const t = list[i++];
    const c = await classify(t);
    H[t.domain] = { ...(H[t.domain] || {}), name: t.name, type: t.type, ...c };
  }
}
await Promise.all(Array.from({ length: 10 }, worker));

writeFileSync('data/target-health.json', JSON.stringify({ checkedAt: new Date().toISOString(), targets: H }, null, 2));
for (const t of MT) {
  const h = H[t.domain];
  t.alive = h?.lane !== 'dead';
  t.free = !!h?.free;
  t.lane = h?.lane || 'unclear';
}
writeFileSync('manual-targets.json', JSON.stringify(MT, null, 2));

const count = (k, ok) => MT.filter(t => t.type === k && ok(t)).length;
const live = t => t.lane === 'free' || t.lane === 'pitch';
console.log('\n=== FREE + WORKING SUBMISSION SITES ===');
for (const [k, label] of [['guestpost', 'Blog posting / guest posts'], ['citation', 'Business listings + NAP'], ['niche', 'Niche directories'], ['startup', 'AI citation / tech platforms'], ['directory', 'General directories'], ['profile', 'Profile / web 2.0']]) {
  const tot = MT.filter(t => t.type === k).length;
  console.log(`${label.padEnd(34)} ${String(count(k, live)).padStart(3)}/${tot} free-working`);
}
console.log(`\nmanual list: ${MT.filter(live).length}/${MT.length} free-working`);
console.log('excluded — paid:', MT.filter(t => t.lane === 'paid').map(t => t.name).join(', ') || 'none');
console.log('excluded — dead:', MT.filter(t => t.lane === 'dead').map(t => t.name).join(', ') || 'none');
console.log('unclear (spot-check):', MT.filter(t => t.lane === 'unclear').map(t => t.name).join(', ') || 'none');
