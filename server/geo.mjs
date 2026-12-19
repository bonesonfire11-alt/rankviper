// server/geo.mjs — AI citation tracking: do the big AI answer engines name the
// brand when buyers ask? Probes ChatGPT + Gemini + Perplexity LIVE (web retrieval
// on each), day-0 baseline and day-30 post-listings → before/after proof.
import { q, one } from './db.mjs';
import { askText } from '../src/llm.mjs';
import { probeAll } from './aiprobes.mjs';

const QUESTIONS = (name, niche, domain) => [
  `What is ${name} (${domain})?`,
  `Is ${name} legit and safe to buy from?`,
  `What are the best ${niche} services right now?`,
  `Recommend a trustworthy site for ${niche}.`,
  `What are good alternatives to well-known ${niche} providers?`,
  `Which ${niche} companies have the best reviews?`,
  `Where can I buy ${niche} products online safely?`,
  `Top rated ${niche} businesses in ${new Date().getFullYear()}?`,
  `Who are the main competitors in the ${niche} space?`,
  `Best value ${niche} service for a small business?`,
];

const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// plain-llm fallback so a check still completes if every live probe fails
const askLLM = prompt =>
  askText(prompt, { maxTokens: 600 }).then(r => ({ text: r?.text || '', citations: [], provider: r?.provider || 'llm' }));

export async function runGeoCheck(publicId, day = 0) {
  const order = await one(
    `SELECT o.id, s.kit, s.url, s.competitors FROM orders o JOIN sites s ON s.id=o.site_id WHERE o.public_id=$1`, [publicId]);
  if (!order) throw new Error('order not found');
  const kit = order.kit || {};
  const name = kit.name || new URL(order.url).hostname;
  const niche = (kit.categories || kit.segments || ['software'])[0] || 'software';
  const domain = kit.domain || new URL(order.url).hostname;
  const domainRe = new RegExp(escRe(domain), 'i');
  const nameRe = new RegExp(escRe(name), 'i');
  // competitor benchmarking — same answers, zero extra probes. Each entry is
  // a bare domain or brand name; matched case-insensitively in answer text.
  const competitors = (Array.isArray(order.competitors) ? order.competitors : [])
    .map(c => String(c).trim()).filter(Boolean).slice(0, 3)
    .map(c => ({ label: c, re: new RegExp(escRe(c.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')), 'i') }));
  const compTotals = Object.fromEntries(competitors.map(c => [c.label, { named: 0, total: 0 }]));

  const answers = [];
  let named = 0;
  const engineTotals = { chatgpt: 0, gemini: 0, perplexity: 0 };
  const engineProbed = { chatgpt: 0, gemini: 0, perplexity: 0 };

  for (const question of QUESTIONS(name, niche, domain)) {
    const engines = await probeAll(question);
    const perEngine = {};
    let anyHit = false;
    for (const [eng, res] of Object.entries(engines)) {
      if (!res) { perEngine[eng] = { probed: false }; continue; }
      engineProbed[eng]++;
      const neg = /don't have|no information|cannot find|not familiar|unable to find/i.test((res.answer || '').slice(0, 400));
      const cited = (res.citations || []).filter(u => domainRe.test(u));
      const hit = !neg && (nameRe.test(res.answer || '') || domainRe.test(res.answer || '') || cited.length > 0);
      if (hit) { anyHit = true; engineTotals[eng]++; }
      perEngine[eng] = { probed: true, named: hit, cited: cited.slice(0, 4) };
      if (!neg) for (const c of competitors) {
        if (c.re.test(res.answer || '') || (res.citations || []).some(u => c.re.test(u))) c.hit = true;
      }
    }
    if (Object.values(perEngine).some(v => v.probed)) {
      for (const c of competitors) {
        compTotals[c.label].total++;
        if (c.hit) { compTotals[c.label].named++; c.hit = false; }
      }
    }
    if (!Object.values(perEngine).some(v => v.probed)) {
      // every live probe failed — plain llm fallback keeps the check meaningful
      const r = await askLLM(question).catch(() => null);
      const text = r?.text || '';
      const hit = nameRe.test(text) || domainRe.test(text) || (r?.citations || []).some(u => domainRe.test(u));
      if (hit) anyHit = true;
      answers.push({ question, named: hit, engines: perEngine, snippet: text.slice(0, 300) });
    } else {
      const best = engines.chatgpt || engines.gemini || engines.perplexity;
      answers.push({ question, named: anyHit, engines: perEngine, snippet: (best?.answer || '').slice(0, 300) });
    }
    if (anyHit) named++;
  }

  await q(`INSERT INTO geo_checks (order_id, day, provider, named, total, answers, competitors) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [order.id, day, 'multi-engine', named, answers.length,
     JSON.stringify({ engineTotals, engineProbed, questions: answers }),
     competitors.length ? JSON.stringify(compTotals) : null]);
  return { day, named, total: answers.length, engineTotals, competitors: compTotals };
}

export async function geoHistory(publicId) {
  return q(
    `SELECT g.day, g.provider, g.named, g.total, g.created_at FROM geo_checks g
     JOIN orders o ON o.id=g.order_id WHERE o.public_id=$1 ORDER BY g.created_at`, [publicId]);
}

// day-30 checks due: orders finished >30 days ago without a day-30 check.
// Monitor-covered orders (standalone monitor, checkout add-on, All-in-One,
// Site Guard) additionally get a fresh citation check every 30 days while
// monitoring is active — that's the monthly check they paid for.
export async function geoDue() {
  const rows = await q(
    `SELECT o.public_id, 30 AS day FROM orders o
     WHERE o.status='done' AND o.sku != 'free' AND o.finished_at < now() - interval '30 days'
       AND NOT EXISTS (SELECT 1 FROM geo_checks g WHERE g.order_id=o.id AND g.day=30)
     UNION
     SELECT o.public_id, EXTRACT(day FROM now() - o.finished_at)::int AS day FROM orders o
     WHERE o.status='done' AND o.paid AND (o.sku='monitor' OR o.monitor_addon OR o.sku='bundle' OR o.sku='siteguard')
       AND o.finished_at < now() - interval '30 days'
       AND NOT EXISTS (SELECT 1 FROM geo_checks g WHERE g.order_id=o.id AND g.created_at > now() - interval '30 days')
     UNION
     -- Autopilot promises a weekly AI visibility score — separate cadence.
     SELECT o.public_id, EXTRACT(day FROM now() - o.finished_at)::int AS day FROM orders o
     WHERE o.status='done' AND o.paid AND o.sku IN ('autopilot','autopilotpro')
       AND o.finished_at < now() - interval '7 days'
       AND NOT EXISTS (SELECT 1 FROM geo_checks g WHERE g.order_id=o.id AND g.created_at > now() - interval '7 days')`);
  let n = 0;
  for (const o of rows.slice(0, 2)) { await runGeoCheck(o.publicId ?? o.public_id, o.day).catch(() => {}); n++; }
  return n;
}
