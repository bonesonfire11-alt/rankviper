// server/concierge.mjs — tier-1 manual fulfillment: for concierge SKUs the
// platforms that matter (Google Business, Bing Places, Yelp, Apple, Facebook,
// LinkedIn) plus the Wikidata entity are done by humans. This module creates
// the per-order checklist, pre-compiles every fact the operator needs, and
// exposes progress on the customer dashboard.
import { q, one } from './db.mjs';
import { SKUS } from './plans.mjs';

export async function ensureConciergeSchema() {
  await q(`CREATE TABLE IF NOT EXISTS concierge_tasks (
    id SERIAL PRIMARY KEY,
    order_id uuid REFERENCES orders(id),
    task TEXT NOT NULL,
    platform TEXT,
    status TEXT NOT NULL DEFAULT 'todo',   -- todo | doing | done | blocked
    notes TEXT,
    proof_url TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    done_at TIMESTAMPTZ,
    UNIQUE(order_id, task)
  )`);
}

// the canonical tier-1 checklist — order matters, GBP first
const TIER1 = [
  { task: 'google_business', platform: 'Google Business Profile', hint: 'verify ownership (phone/video/postcard) — fill hours, categories, services, description from kit' },
  { task: 'bing_places', platform: 'Bing Places', hint: 'import from GBP if verified, else manual — feeds Copilot answers' },
  { task: 'apple_business', platform: 'Apple Business Connect', hint: 'needs Apple ID + business email — powers Apple Maps + Siri' },
  { task: 'yelp', platform: 'Yelp', hint: 'claim or create business page — phone verification required' },
  { task: 'facebook_page', platform: 'Facebook Page', hint: 'create/claim page, fill about, link website' },
  { task: 'linkedin_page', platform: 'LinkedIn Company Page', hint: 'create page with logo + tagline from kit' },
  { task: 'wikidata_entity', platform: 'Wikidata', hint: 'create entity: instance-of business, official website, founding year, socials — feeds knowledge graphs AI engines read' },
  { task: 'crunchbase', platform: 'Crunchbase', hint: 'free company profile — strong entity signal' },
  { task: 'trustpilot', platform: 'Trustpilot', hint: 'claim profile, verify domain — review velocity starts here' },
  { task: 'instagram', platform: 'Instagram Business', hint: 'convert/create business account linked to FB page' },
];

export async function createConciergeChecklist(orderId) {
  await ensureConciergeSchema();
  for (const t of TIER1) {
    await q('INSERT INTO concierge_tasks (order_id, task, platform, notes) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [orderId, t.task, t.platform, t.hint]);
  }
  return TIER1.length;
}

// fire checklists for paid concierge orders that lack one — called from maintenance
export async function conciergeSweep() {
  await ensureConciergeSchema();
  const conciergeSkus = Object.keys(SKUS).filter(k => SKUS[k].concierge);
  const rows = await q(
    `SELECT o.id FROM orders o
      WHERE o.paid IS TRUE AND o.sku = ANY($1)
        AND NOT EXISTS (SELECT 1 FROM concierge_tasks t WHERE t.order_id=o.id)`,
    [conciergeSkus]);
  for (const r of rows) await createConciergeChecklist(r.id);
  return rows.length;
}

// everything the operator needs to do the work without asking the customer anything
export async function conciergeBrief(publicId) {
  const order = await one(
    `SELECT o.id, o.public_id, o.sku, s.kit, s.url, c.email FROM orders o
       JOIN sites s ON s.id=o.site_id JOIN customers c ON c.id=o.customer_id
      WHERE o.public_id=$1`, [publicId]);
  if (!order) throw new Error('order not found');
  const tasks = await q('SELECT task, platform, status, notes, proof_url, done_at FROM concierge_tasks WHERE order_id=$1 ORDER BY id', [order.id]);
  const k = order.kit || {};
  const facts = {
    businessName: k.name,
    website: order.url,
    email: k.contact?.email || order.email,
    phone: k.contact?.phone || '(not provided — ask customer)',
    address: [k.contact?.address1, k.contact?.city, k.contact?.state, k.contact?.zip, k.contact?.country].filter(Boolean).join(', ') || '(not provided)',
    founded: k.founded, employees: k.employees,
    descriptionShort: k.descriptions?.short, descriptionLong: k.descriptions?.long,
    logo: k.assets?.logo,
    socials: k.socials,
    categories: k.categories || k.segments,
  };
  // pre-compiled wikidata entity facts — paste-ready
  const wikidata = {
    instanceOf: 'business',
    officialWebsite: order.url,
    inception: k.founded,
    officialName: k.name,
    description: k.descriptions?.short,
    sameAs: Object.values(k.socials || {}).filter(v => typeof v === 'string'),
  };
  return { facts, tasks, wikidata };
}

// customer-facing progress
export async function conciergeProgress(publicId) {
  const order = await one('SELECT id FROM orders WHERE public_id=$1', [publicId]);
  if (!order) return [];
  return q('SELECT task, platform, status, proof_url, done_at FROM concierge_tasks WHERE order_id=$1 ORDER BY id', [order.id]);
}

// ops: update a task (POST /api/ops/concierge with OPS_KEY)
export async function updateTask(publicId, task, { status, notes, proofUrl }) {
  const order = await one('SELECT id FROM orders WHERE public_id=$1', [publicId]);
  if (!order) throw new Error('order not found');
  await q(
    `UPDATE concierge_tasks SET status=$3, notes=COALESCE($4, notes), proof_url=COALESCE($5, proof_url),
       done_at = CASE WHEN $3='done' THEN now() ELSE done_at END
     WHERE order_id=$1 AND task=$2`,
    [order.id, task, status, notes, proofUrl]);
  return { ok: true };
}
