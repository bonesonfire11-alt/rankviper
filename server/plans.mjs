// server/plans.mjs — SKU definitions + directory matching.
import { loadJSON } from '../src/state.mjs';

export const SKUS = {
  // ── the three plans we sell: Starter (listings), Complete (everything,
  // one payment), Autopilot (monthly content). Monitoring + site health are
  // folded into plans — never sold separately anymore.
  free:    { name: 'Free taste', priceCents: 0, cap: 5, tiers: [1, 2], concierge: false, monitorDays: 0 },
  audit:   { name: 'SEO + AI Audit Report', priceCents: 0, cap: 0, tiers: [], concierge: false, monitorDays: 0, auditOnly: true },
  // Starter now bundles the on-page fix pass — sold for small non-ecommerce
  // sites only (≤15 pages); bigger sites → Complete, stores → ecom SKUs
  starter: { name: 'Starter', priceCents: 4799, cap: 50, tiers: [1, 2], concierge: false, monitorDays: 30, guarantee: 15, includesAudit: true, fixPlan: true, maxPages: 15, noEcom: true },
  bundle:  { name: 'Complete', priceCents: 19700, cap: 150, tiers: [1, 2, 3], concierge: true, monitorDays: 365, includesAudit: true, fixPlan: true, guarantee: 60 },
  autopilot: { name: 'Content Autopilot — monthly', priceCents: 4999, annualCents: 49990, cap: 0, tiers: [], concierge: false, auditOnly: true, recurring: true, content: true, siteGuard: true },

  // ── ecommerce — flat price by catalog size: up to 100 / 100-500 / 500+ ──
  ecomonpage: { name: 'Ecommerce On-Page SEO', priceCents: 4799, ecom: true,
    priceTiers: [[100, 4799], [500, 9799], [Infinity, 19999]],
    cap: 0, tiers: [], concierge: false, auditOnly: true, fixPlan: true },
  ecombundle: { name: 'Ecommerce Complete — on + off-page', priceCents: 9799, ecom: true,
    priceTiers: [[100, 9799], [500, 14799], [Infinity, 24999]],
    cap: 50, tiers: [1, 2], concierge: true, monitorDays: 180, includesAudit: true, fixPlan: true },

  // ── paid deep report: full page-by-page audit as a branded PDF — the
  // cheap entry product; whitelabel = agency resell rights, neutral branding ──
  report:  { name: 'Deep Site Audit — full PDF report', priceCents: 1499, cap: 0, tiers: [], concierge: false, monitorDays: 0, auditOnly: true },
  agreport:{ name: 'Deep Site Audit — whitelabel (agency resell)', priceCents: 2499, cap: 0, tiers: [], concierge: false, monitorDays: 0, auditOnly: true, whitelabel: true },

  // ── add-on: hand-placed guest posts on real niche blogs — monthly ──
  guestposts: { name: 'PR Placements — guest posts', priceCents: 9900, cap: 0, tiers: [],
    concierge: false, recurring: true, guestPosts: 2, monitorDays: 0 },

  // ── no longer sold — kept so existing orders, entitlements and checkout
  // links keep working exactly as purchased ──
  auditfix:{ name: 'On-page Fix Kit', priceCents: 8799, cap: 0, tiers: [], concierge: false, monitorDays: 0, auditOnly: true, fixPlan: true, legacy: true },
  growth:  { name: 'Growth',  priceCents: 9799, cap: 150, tiers: [1, 2, 3], concierge: false, monitorDays: 30, guarantee: 40, legacy: true },
  offpage: { name: 'Off-page — High DA/PA', priceCents: 13799, cap: 80, tiers: [1], concierge: true, monitorDays: 45, guarantee: 25, legacy: true },
  full:    { name: 'Go For Both', priceCents: 18799, cap: 150, tiers: [1, 2, 3], concierge: false, monitorDays: 60, includesAudit: true, fixPlan: true, guarantee: 40, legacy: true },
  monitor: { name: 'Monitor — monthly add-on', priceCents: 1799, annualCents: 17990, cap: 0, tiers: [], concierge: false, monitorDays: 365, auditOnly: true, fixPlan: true, recurring: true, legacy: true },
  siteguard: { name: 'Site Guard — weekly monitoring', priceCents: 2799, annualCents: 27990, cap: 0, tiers: [], concierge: false, auditOnly: true, recurring: true, siteGuard: true, legacy: true },
  agency:  { name: 'Agency — Reseller', priceCents: 29700, annualCents: 297000, cap: 0, tiers: [], concierge: false, auditOnly: true, recurring: true, agency: true, legacy: true },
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

// ecommerce flat pricing: catalog size → first tier that covers it
export function ecomPrice(plan, qty) {
  const t = (plan.priceTiers || []).find(([max]) => qty <= max);
  return t ? t[1] : plan.priceCents;
}

// What SHOULD this site buy? Runs off the pre-checkout crawl (sitean.mjs):
//   store      → ecombundle, priced by catalog size
//   ≤15 pages  → starter (on-page fixes now included at this size)
//   bigger     → bundle — flat $197 regardless of page count
// Returns the recommended sku + a plain-English reason for the checkout banner.
export function recommendPlan(site = {}) {
  const { isEcom, pageCount, productCount, platform } = site;
  if (isEcom) {
    const qty = productCount || Math.min(Math.max(pageCount || 50, 50), 500);
    return {
      sku: 'ecombundle', qty,
      priceCents: ecomPrice(SKUS.ecombundle, qty),
      reason: `looks like an online store${platform ? ` (${platform})` : ''} — ~${productCount || pageCount || '?'} product pages detected. Ecommerce plans price by catalog size and include product-page fixes.`,
    };
  }
  if (pageCount && pageCount > (SKUS.starter.maxPages || 15)) {
    return { sku: 'bundle', priceCents: SKUS.bundle.priceCents,
      reason: `~${pageCount} pages detected — Starter covers sites up to ${SKUS.starter.maxPages} pages; Complete handles any size, on-page + off-page.` };
  }
  return { sku: 'starter', priceCents: SKUS.starter.priceCents,
    reason: `${pageCount ? `~${pageCount} pages, ` : ''}service/business site — Starter's on-page fixes + 50 listings fits (sites up to ${SKUS.starter.maxPages} pages).` };
}

// Does the chosen SKU actually fit this site? Used to warn at checkout.
export function planMismatch(sku, site = {}) {
  const plan = SKUS[sku];
  if (!plan || site.analyzed === false) return null;
  if (site.isEcom && plan.noEcom) return 'store-on-basic';      // store buying Starter
  if (site.isEcom && !plan.ecom) return 'store-on-basic';       // store buying Complete etc.
  if (!site.isEcom && plan.ecom) return 'ecomplan-on-basic';    // normal site buying an ecom plan
  if (plan.maxPages && site.pageCount && site.pageCount > plan.maxPages) return 'too-big';
  return null;
}

export function checkoutUrlFor(sku) {
  return process.env[`CHECKOUT_URL_${sku.toUpperCase()}`] || process.env.CHECKOUT_URL_DEFAULT || null;
}
