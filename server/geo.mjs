// server/geo.mjs — AI citation tracking: do ChatGPT/Perplexity-style answers
// name the brand? Run day-0 (baseline) and day-30 (post-listings) → before/after.
// Needs an LLM key: OPENROUTER_API_KEY (any model) or ANTHROPIC_API_KEY.
import { q, one } from './db.mjs';
import { askText } from '../src/llm.mjs';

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

const askLLM = prompt => askText(prompt, { maxTokens: 600 });

export async function runGeoCheck(publicId, day = 0) {
  const order = await one(
    `SELECT o.id, s.kit, s.url FROM orders o JOIN sites s ON s.id=o.site_id WHERE o.public_id=$1`, [publicId]);
  if (!order) throw new Error('order not found');
  const kit = order.kit || {};
  const name = kit.name || new URL(order.url).hostname;
  const niche = (kit.categories || kit.segments || ['software'])[0] || 'software';
  const domain = kit.domain || new URL(order.url).hostname;
  const llm = await askLLM('ping').catch(() => null);
  if (!llm) return { skipped: true, reason: 'no OPENROUTER_API_KEY / ANTHROPIC_API_KEY set' };

  const answers = [];
  let named = 0;
  for (const question of QUESTIONS(name, niche, domain)) {
    const r = await askLLM(question);
    const text = r?.text || '';
    const hit = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(text)
      || new RegExp(domain.replace(/\./g, '\\.'), 'i').test(text);
    if (hit) named++;
    answers.push({ question, named: hit, snippet: text.slice(0, 300) });
  }
  await q(`INSERT INTO geo_checks (order_id, day, provider, named, total, answers) VALUES ($1,$2,$3,$4,$5,$6)`,
    [order.id, day, llm.provider, named, answers.length, JSON.stringify(answers)]);
  return { day, named, total: answers.length, provider: llm.provider };
}

export async function geoHistory(publicId) {
  return q(
    `SELECT g.day, g.provider, g.named, g.total, g.created_at FROM geo_checks g
     JOIN orders o ON o.id=g.order_id WHERE o.public_id=$1 ORDER BY g.created_at`, [publicId]);
}

// day-30 checks due: orders finished >30 days ago without a day-30 check.
export async function geoDue() {
  const rows = await q(
    `SELECT o.public_id FROM orders o
     WHERE o.status='done' AND o.finished_at < now() - interval '30 days'
       AND NOT EXISTS (SELECT 1 FROM geo_checks g WHERE g.order_id=o.id AND g.day=30)`);
  let n = 0;
  for (const o of rows.slice(0, 2)) { await runGeoCheck(o.public_id, 30).catch(() => {}); n++; }
  return n;
}
