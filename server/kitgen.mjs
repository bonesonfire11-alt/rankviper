// server/kitgen.mjs — generate a listing kit from a site URL.
// Template-based by default; if ANTHROPIC_API_KEY or OPENAI_API_KEY is set,
// upgrade descriptions with an LLM pass later (hook is in polishKit()).
const TAG = (html, re) => (html.match(re)?.[1] || '').trim();

const fetchPage = u => fetch(u, {
  headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RankViper/1.0)' },
  signal: AbortSignal.timeout(15000), redirect: 'follow',
}).then(r => r.text()).catch(() => '');

// Walk JSON-LD trees/graphs to find a PostalAddress, flattened to flat fields
function flatJsonld(node, out = {}) {
  if (Array.isArray(node)) { node.forEach(n => flatJsonld(n, out)); return out; }
  if (!node || typeof node !== 'object') return out;
  const types = [].concat(node['@type'] || []);
  if (types.includes('PostalAddress')) {
    out.address1 = out.address1 || node.streetAddress || '';
    out.city = out.city || node.addressLocality || '';
    out.state = out.state || node.addressRegion || '';
    out.zip = out.zip || node.postalCode || '';
  }
  for (const key of ['address', '@graph', 'founder', 'branch']) flatJsonld(node[key], out);
  return out;
}

export async function fetchSiteInfo(url) {
  const u = url.startsWith('http') ? url : `https://${url}`;
  const res = await fetch(u, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RankViper/1.0)' },
    signal: AbortSignal.timeout(15000), redirect: 'follow',
  });
  const html = await res.text();
  const finalUrl = res.url || u;
  const domain = new URL(finalUrl).hostname.replace(/^www\./, '');
  // Contact details usually live on /contact or /about — follow and merge.
  const contactHref = html.match(/href=["']([^"']*(contact|about-us|about|impressum)[^"']*)["']/i)?.[1];
  let contactHtml = '';
  if (contactHref) {
    try { contactHtml = await fetchPage(new URL(contactHref, finalUrl).href); } catch { /* single page is fine */ }
  }
  const blob = html + '\n' + contactHtml;
  // JSON-LD PostalAddress is authoritative — one coherent address instead of
  // mixing regex hits from different addresses on the same page
  const jsonld = {};
  for (const m of blob.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { const d = JSON.parse(m[1]); Object.assign(jsonld, flatJsonld(d)); } catch { /* malformed block */ }
  }
  const name = TAG(html, /<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)/i)
    || TAG(html, /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:site_name/i)
    || TAG(html, /<title[^>]*>([^<]+)/i).split(/[\|\-–—]/)[0].trim()
    || domain.split('.')[0];
  const description = TAG(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)/i)
    || TAG(html, /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)/i)
    || TAG(html, /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description/i);
  const h1 = TAG(html, /<h1[^>]*>([^<]+)/i);
  const email = (blob.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/) || [])[0] || '';
  // international first, US-style fallback — skip obvious non-phones
  const phone = (blob.match(/\+\d[\d\s().\/-]{6,17}\d/) || blob.match(/\(\d{2,5}\)[\s.-]?\d{3,4}[\s.-]?\d{4}/)
    || blob.match(/\+?1?[\s.-]?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/) || [])[0] || '';
  // street-ish address (US/UK/EU common formats)
  const address = jsonld.address1
    || (blob.match(/\d{1,6}\s+[\w\s.,'-]{2,40}\b(street|st|road|rd|avenue|ave|boulevard|blvd|lane|ln|drive|dr|way|court|ct|suite|ste|plaza|square|sq)\b[^\n<"\\]{0,30}/i) || [])[0]?.trim() || '';
  const city = (jsonld.city ? [jsonld.city, jsonld.state, jsonld.zip].filter(Boolean).join(', ') : '')
    || (blob.match(/\b([A-Z][a-zA-Z]+(?:\s[A-Z][a-zA-Z]+)?)\s*,?\s+([A-Z]{2}|[A-Z][a-z]+)\s+(\d{4,6}|[A-Z]\d[A-Z]\s?\d[A-Z]\d)\b/) || [])[0] || '';
  const logo = TAG(html, /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i)
    || TAG(html, /<link[^>]+rel=["'](?:apple-touch-icon|icon)["'][^>]+href=["']([^"']+)/i);
  const socials = [...html.matchAll(/https?:\/\/(www\.)?(twitter\.com|x\.com|facebook\.com|linkedin\.com|instagram\.com|youtube\.com)\/[^\s"'<>]+/gi)]
    .map(m => m[0]).filter((v, i, a) => a.indexOf(v) === i).slice(0, 6);
  return { url: finalUrl, domain, name, description, h1, email, phone, address, city, logo, socials };
}

export function buildKit(info, { country = 'us', segments = [] } = {}) {
  const n = info.name || info.domain;
  const base = (info.description || `${n} — visit ${info.domain} for details.`).replace(/\s+/g, ' ').trim();
  const short = base.slice(0, 120);
  const medium = base.length > 120 ? base.slice(0, 250) : `${base} ${n} serves customers online — learn more at the official site.`.slice(0, 250);
  const long = `${medium} ${n} is listed in this directory to help customers discover and verify the business.`.slice(0, 500);
  return {
    name: n,
    url: info.url,
    domain: info.domain,
    tagline: (info.h1 || short).slice(0, 80),
    descriptions: { short, medium, long },
    categories: segments.length ? segments : ['business'],
    founded: info.founded || '2020',
    employees: info.employees || '1-10',
    keywords: [n, info.domain.split('.')[0], ...segments],
    contact: {
      email: info.email || `contact@${info.domain}`,
      signupEmailMode: process.env.SIGNUP_EMAIL_MODE || 'plain',
      phone: info.phone || '',
      phoneDisplay: info.phone || '',
      // name fields split from the site name — many dirs require them and a
      // brand-name split beats an empty required field
      firstName: n.trim().split(/\s+/)[0],
      lastName: n.trim().split(/\s+/).slice(1).join(' ') || n.trim().split(/\s+/)[0],
      address1: info.address || '',
      city: info.city || '',
      website: info.url,
    },
    socials: info.socials || [],
    assets: { logo: info.logo || '', screenshots: [] },
    country,
    segments,
    generatedAt: new Date().toISOString(),
  };
}

export async function kitFromUrl(url, opts = {}) {
  const info = await fetchSiteInfo(url);
  return { info, kit: buildKit(info, opts) };
}

// What's missing that a buyer should supply? Hard gaps block the order
// (can't submit a listing without them); soft gaps are enrichment requests
// that improve fill rate on local/contact-heavy directories.
export function kitGaps(kit) {
  const hard = [], soft = [];
  const c = kit.contact || {};
  const d = kit.descriptions || {};
  const hasDesc = [kit.descriptionLong, d.long, d.medium, kit.descriptionMedium, d.short, kit.descriptionShort, kit.tagline]
    .some(s => (s || '').length >= 80);
  if (!kit.name || kit.name.length < 2) hard.push('business_name');
  if (!hasDesc) hard.push('description');
  const hasEmail = c.email && c.email.includes('@') && !/example\.(com|org)/.test(c.email);
  if (!hasEmail) hard.push('contact_email');
  if (!c.phone) soft.push('phone');
  if (!c.address1 && !c.city) soft.push('address_or_city');
  if (!kit.founded || kit.founded === '2020') soft.push('founded_year');
  if (!kit.employees || kit.employees === '1-10') soft.push('team_size');
  if (!(kit.assets?.logo)) soft.push('logo_url');
  if (!c.firstName) soft.push('contact_name');
  if (!(kit.socials?.length || Object.keys(kit.socials || {}).length)) soft.push('social_profiles');
  return { hard, soft };
}

// Merge buyer-supplied answers into the kit, then re-check gaps.
export function mergeKitInfo(kit, info = {}) {
  const next = JSON.parse(JSON.stringify(kit));
  next.contact = { ...(next.contact || {}) };
  const descs = next.descriptions || (next.descriptions = {});
  if (info.business_name) next.name = info.business_name;
  if (info.description) {
    const t = info.description.trim();
    descs.short = t.slice(0, 120); descs.medium = t.slice(0, 250); descs.long = t.slice(0, 500);
    next.descriptionShort = descs.short; next.descriptionMedium = descs.medium; next.descriptionLong = descs.long;
  }
  if (info.contact_email) next.contact.email = info.contact_email;
  if (info.phone) { next.contact.phone = info.phone; next.contact.phoneDisplay = info.phone; }
  if (info.address_or_city) { next.contact.city = info.address_or_city; next.contact.address1 = info.address_or_city; }
  if (info.contact_name) {
    const [f, ...rest] = info.contact_name.trim().split(/\s+/);
    next.contact.firstName = f; next.contact.lastName = rest.join(' ') || f;
  }
  if (info.logo_url) { next.assets = { ...(next.assets || {}), logo: info.logo_url }; }
  if (info.founded_year) next.founded = String(info.founded_year).trim();
  if (info.team_size) next.employees = String(info.team_size).trim();
  if (info.social_profiles) {
    const arr = Array.isArray(info.social_profiles) ? info.social_profiles : String(info.social_profiles).split(/[\s,]+/).filter(Boolean);
    next.socials = Array.isArray(next.socials) ? [...new Set([...next.socials, ...arr])] : { ...(next.socials || {}), list: arr };
  }
  // "ask once" flag — customer dismissed the details prompt; the card stays
  // but the modal never auto-opens again
  if (info.intake_dismissed) next.intakeDismissed = true;
  return next;
}
