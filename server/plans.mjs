// server/plans.mjs — SKU definitions + directory matching.
import { loadJSON } from '../src/state.mjs';

export const SKUS = {
  free:    { name: 'Free taste', priceCents: 0, cap: 5, tiers: [1, 2], concierge: false, monitorDays: 0 },
  audit:   { name: 'SEO + AI Audit Report', priceCents: 0, cap: 0, tiers: [], concierge: false, monitorDays: 0, auditOnly: true },
  auditfix:{ name: 'On-page Fix Kit', priceCents: 8799, cap: 0, tiers: [], concierge: false, monitorDays: 0, auditOnly: true, fixPlan: true },
  // guarantee = minimum verified-live listings within 60 days of finish,
  // else we keep submitting or refund the difference (see /refund/)
  starter: { name: 'Starter', priceCents: 4799, cap: 50, tiers: [1, 2], concierge: false, monitorDays: 14, guarantee: 15 },
  growth:  { name: 'Growth',  priceCents: 9799, cap: 150, tiers: [1, 2, 3], concierge: false, monitorDays: 30, guarantee: 40 },
  offpage: { name: 'Off-page — High DA/PA', priceCents: 13799, cap: 80, tiers: [1], concierge: true, monitorDays: 45, guarantee: 25 },
  full:    { name: 'Go For Both', priceCents: 18799, cap: 150, tiers: [1, 2, 3], concierge: false, monitorDays: 60, includesAudit: true, fixPlan: true, guarantee: 40 },
  bundle:  { name: 'All-in-One — Complete', priceCents: 39700, cap: 150, tiers: [1, 2, 3], concierge: true, monitorDays: 365, includesAudit: true, fixPlan: true, guarantee: 60 },
  // Monitor is sold ONLY as a checkout add-on to a paid plan — never standalone.
  monitor: { name: 'Monitor — monthly add-on', priceCents: 1799, annualCents: 17990, cap: 0, tiers: [], concierge: false, monitorDays: 365, auditOnly: true, fixPlan: true, recurring: true },
  autopilot: { name: 'Content Autopilot — monthly', priceCents: 7799, annualCents: 77990, cap: 0, tiers: [], concierge: false, auditOnly: true, recurring: true, content: true },
  // Site Guard standalone: weekly site-health crawl + weekly AI visibility
  // score — no CMS access needed, runs on the public site. (RankYak sells
  // the equivalent for $99/mo.)
  siteguard: { name: 'Site Guard — weekly monitoring', priceCents: 2799, annualCents: 27990, cap: 0, tiers: [], concierge: false, auditOnly: true, recurring: true, siteGuard: true },

  agency:  { name: 'Agency — Reseller', priceCents: 29700, annualCents: 297000, cap: 0, tiers: [], concierge: false, auditOnly: true, recurring: true, agency: true },
  // ── legacy SKUs: no longer sold, kept so existing orders keep working ──
  pro:     { name: 'Pro (legacy)',     priceCents: 12900, cap: 150, tiers: [1, 2, 3], concierge: true, monitorDays: 90, legacy: true },
  volume:  { name: 'Volume (legacy)',  priceCents: 14900, cap: 300, tiers: [1, 2, 3], concierge: false, includeUnverified: true, monitorDays: 30, legacy: true },
  autopilotpro: { name: 'Autopilot + Concierge (legacy)', priceCents: 14900, cap: 0, tiers: [], concierge: true, auditOnly: true, recurring: true, content: true, legacy: true },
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
