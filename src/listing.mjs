// listing.mjs — find the REAL public listing URL for a submission.
// A submit/register/thank-you page is never the deliverable — the customer
// wants the profile/listing page they can visit. We scan page links for
// same-directory candidates and score them by how listing-like they look.

export const NONLISTING_PATH = /submit|register|login|log-in|sign-?in|sign-?up|signup|search|add[-_]|join|pricing|price|plan|cart|checkout|settings|password|forgot|unsubscribe|mail|feed|rss|api\/|oauth|callback|wp-admin|wp-login/i;
const BAD_PATH = NONLISTING_PATH;
const GOOD_PATH = /listing|profile|compan|business|firm|agency|software|product|service|vendor|review|item|show|detail|tool|app|site|store|member|provider|solution/i;

// hrefs: raw href array (from page.$$eval or html regex)
// dirDomain: the directory's domain (saashub.com)
// siteDomain: the customer's domain (topantivirussales.com)
// siteName: the customer's business name
export function listingCandidate(hrefs, dirDomain, siteDomain, siteName) {
  const dom = (dirDomain || '').toLowerCase().replace(/^www\./, '');
  const sdom = (siteDomain || '').toLowerCase().replace(/^www\./, '').split('.')[0];
  const slug = (siteName || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const seen = new Set();
  const scored = [];
  for (const raw of hrefs || []) {
    let u;
    try { u = new URL(raw); } catch { continue; }
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== dom && !host.endsWith('.' + dom)) continue;           // must be on the directory
    if (u.pathname === '/' || u.pathname.length < 3) continue;          // homepage isn't a listing
    if (BAD_PATH.test(u.pathname)) continue;                            // submit/auth/etc aren't listings
    const clean = u.origin + u.pathname;
    if (seen.has(clean)) continue;
    seen.add(clean);
    const low = clean.toLowerCase();
    let score = 0;
    if (sdom && sdom.length > 3 && low.includes(sdom)) score += 10;     // our domain in the URL path
    if (slug && slug.length > 4 && low.includes(slug)) score += 8;      // business-name slug
    if (GOOD_PATH.test(u.pathname)) score += 3;                         // listing-ish path segment
    if (score > 0) scored.push([score, clean]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  return scored[0]?.[1] || null;
}

// Same check for fetched HTML — extract hrefs, then score.
export function listingFromHtml(html, dirDomain, siteDomain, siteName) {
  const hrefs = [...(html || '').matchAll(/<a[^>]+href=["']([^"'<>]+)["']/gi)].map(m => {
    try { return new URL(m[1], `https://${dirDomain}`).href; } catch { return null; }
  }).filter(Boolean);
  return listingCandidate(hrefs, dirDomain, siteDomain, siteName);
}
