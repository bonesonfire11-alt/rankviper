// server/plans.mjs — SKU definitions + directory matching.
import { loadJSON } from '../src/state.mjs';

export const SKUS = {
  free:    { name: 'Free taste', priceCents: 0, cap: 5, tiers: [1, 2], concierge: false, monitorDays: 0 },
  audit:   { name: 'SEO + AI Audit Report', priceCents: 0, cap: 0, tiers: [], concierge: false, monitorDays: 0, auditOnly: true },
  auditfix:{ name: 'Audit + We Fix It', priceCents: 9999, cap: 0, tiers: [], concierge: false, monitorDays: 0, auditOnly: true, fixPlan: true },
  starter: { name: 'Starter', priceCents: 3900, cap: 50, tiers: [1, 2], concierge: false, monitorDays: 14 },
  growth:  { name: 'Growth',  priceCents: 7900, cap: 150, tiers: [1, 2, 3], concierge: false, monitorDays: 30 },
  pro:     { name: 'Pro',     priceCents: 12900, cap: 150, tiers: [1, 2, 3], concierge: true, monitorDays: 90 },
  volume:  { name: 'Volume',  priceCents: 14900, cap: 300, tiers: [1, 2, 3], concierge: false, includeUnverified: true, monitorDays: 30 },
  offpage: { name: 'Off-page — High-Authority Listings', priceCents: 14999, cap: 80, tiers: [1], concierge: true, monitorDays: 45 },
  full:    { name: 'Complete SEO Package', priceCents: 19999, cap: 150, tiers: [1, 2, 3], concierge: true, monitorDays: 60, includesAudit: true, fixPlan: true },
  monitor: { name: 'Monitor — monthly', priceCents: 1499, cap: 0, tiers: [], concierge: false, monitorDays: 365, auditOnly: true, fixPlan: true, recurring: true },
  autopilot: { name: 'Content Autopilot — monthly', priceCents: 6900, cap: 0, tiers: [], concierge: false, auditOnly: true, recurring: true, content: true },
  autopilotpro: { name: 'Autopilot + Concierge — monthly', priceCents: 14900, cap: 0, tiers: [], concierge: true, auditOnly: true, recurring: true, content: true },
  bundle: { name: 'Everything Bundle — yearly', priceCents: 79900, cap: 150, tiers: [1, 2, 3], concierge: true, monitorDays: 365, content: true },
};

export function verifiedDirs() {
  return loadJSON('verified-directories.json', []);
}

// Which verified directories fit this site + SKU.
// Google-signin-only dirs are excluded (premium add-on, like the incumbent's $39).
// Directories flagged paidTiers stay in — the runner prefers free plans.
export function matchDirs({ country = 'us', segments = [], sku = 'growth' }) {
  const plan = SKUS[sku] || SKUS.growth;
  const verified = verifiedDirs();
  // dead-dirs.json: domains proven defunct (parked, DNS dead, parked-for-sale)
  // — prune them from every future order forever
  const dead = new Set(loadJSON('dead-dirs.json', []).map(d => d.domain || d));
  let pool = verified.filter(d =>
    plan.tiers.includes(d.tier || 3) &&
    !d.requires?.googleSignin &&
    !dead.has(d.domain) &&
    (d.countries?.includes('global') || d.countries?.includes(country)));
  if (segments.length) {
    const fits = pool.filter(d => !d.segments?.length || d.segments.some(s => segments.includes(s)));
    // don't starve the list — if segment filtering empties it, fall back to all
    if (fits.length >= Math.min(20, pool.length)) pool = fits;
  }
  pool.sort((a, b) => (a.tier || 9) - (b.tier || 9) || a.name.localeCompare(b.name));
  if (plan.includeUnverified) {
    const known = new Set(pool.map(d => d.name));
    const extra = loadJSON('directories.json', [])
      .filter(d => d.domain && !known.has(d.name) && !dead.has(d.domain) && (d.tier || 3) >= 3);
    pool = pool.concat(extra.map(d => ({ ...d, requires: {} })));
  }
  return pool.slice(0, plan.cap);
}

export function checkoutUrlFor(sku) {
  return process.env[`CHECKOUT_URL_${sku.toUpperCase()}`] || process.env.CHECKOUT_URL_DEFAULT || null;
}
