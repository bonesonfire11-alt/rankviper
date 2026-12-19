// server/sitean.mjs — pre-checkout site intelligence.
// Before a buyer pays, we crawl enough of the site to answer two questions:
//   1. is it an ecommerce store? (products, cart, checkout, platform markers)
//   2. how big is it? (pages from sitemap; product count for ecom pricing)
// The result drives plan recommendation: ecom → ecombundle priced by catalog,
// small non-ecom (≤15 pages) → Starter (on-page fixes included), bigger →
// Complete.

const fetchText = (u, ms = 12000) => fetch(u, {
  headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RankViper/1.0; +https://rankviper.com)' },
  signal: AbortSignal.timeout(ms), redirect: 'follow',
}).then(r => (r.ok ? r.text() : '')).catch(() => '');

// ecommerce signals — weighted: platform fingerprints are decisive, cart UI
// and product structure are strong, lone prices are weak
const ECOM_SIGNS = [
  [/(cdn\.shopify\.com|Shopify\.theme|myshopify\.com|shopify-section)/i, 'shopify', 3],
  [/woocommerce|wc-blocks|add-to-cart|wc_add_to_cart/i, 'woocommerce', 0], // add-to-cart scored separately below
  [/woocommerce/i, 'woocommerce', 3],
  [/bigcommerce|cdn11\.bigcommerce|stencil/i, 'bigcommerce', 3],
  [/wixstores|wix\.com\/stores|com\.wix\.stores/i, 'wix', 3],
  [/squarespace.*commerce|sqs-products|sqs-add-to-cart/i, 'squarespace', 3],
  [/ecwid\.com|ec-storefront|ecwid-store/i, 'ecwid', 3],
  [/magento|Magento_|mage\/cookies/i, 'magento', 3],
  [/prestashop|prestashop\.com/i, 'prestashop', 3],
  [/opencart|route=product\/product/i, 'opencart', 3],
  [/webflow.*commerce|wf-commerce/i, 'webflow', 3],
  [/data-wf-sku|snipcart|paddle\.com\/paddle\.js|lemonsqueezy|gumroad\.com\/js/i, 'checkout-provider', 2],
];

const PRODUCT_PATH = /\/(product|products|item|items|p|collections\/[^/]+\/products)\/[^/?#]+/i;

export async function analyzeSite(url) {
  const u = url.startsWith('http') ? url : `https://${url}`;
  const origin = new URL(u).origin;
  const html = await fetchText(u, 15000);
  const out = { url: u, analyzed: !!html, isEcom: false, platform: null, ecomScore: 0, pageCount: null, productCount: null, pagesSource: null };

  // ── ecommerce detection ──
  if (html) {
    const scores = {};
    for (const [re, plat, w] of ECOM_SIGNS) {
      if (w && re.test(html)) { scores[plat] = (scores[plat] || 0) + w; out.ecomScore += w; }
    }
    // product/cart structure in markup + JSON-LD
    if (/"@type"\s*:\s*"Product"/i.test(html) || /"@type"\s*:\s*"Offer"/i.test(html)) out.ecomScore += 3;
    if (/add[-_ ]?to[-_ ]?cart|add[-_ ]?to[-_ ]?bag|buy[-_ ]?it[-_ ]?now/i.test(html)) out.ecomScore += 2;
    if (/href=["'][^"']*\/(cart|checkout|basket|my-cart)\b/i.test(html)) out.ecomScore += 2;
    if (PRODUCT_PATH.test(html)) out.ecomScore += 1.5;
    const prices = html.match(/["'\s(]\$\s?\d{1,5}(\.\d{2})?/g) || html.match(/&pound;\s?\d{1,5}|€\s?\d{1,5}/g) || [];
    if (prices.length >= 6) out.ecomScore += 1;
    if (/variant|in[-_ ]?stock|out[-_ ]?of[-_ ]?stock|sku[-_:=]/i.test(html)) out.ecomScore += 0.5;

    out.platform = Object.keys(scores).sort((a, b) => scores[b] - scores[a])[0] || null;
    out.isEcom = out.ecomScore >= 3;
  }

  // ── page count: robots.txt → sitemaps (index children too) ──
  const smLocs = [];
  const robots = await fetchText(`${origin}/robots.txt`, 8000);
  for (const m of robots.matchAll(/^sitemap:\s*(\S+)/gim)) smLocs.push(m[1].trim());
  if (!smLocs.length) smLocs.push(`${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`);

  const seen = new Set();
  const countUrls = async (smap, depth) => {
    if (!smap || seen.has(smap) || depth > 1) return { pages: 0, products: 0 };
    seen.add(smap);
    const xml = await fetchText(smap, 10000);
    if (!xml || !xml.includes('<')) return { pages: 0, products: 0 };
    let pages = 0, products = 0;
    const children = [...xml.matchAll(/<sitemap>[\s\S]*?<loc>([^<]+)<\/loc>/gi)].map(m => m[1]);
    if (children.length) {
      // sitemap index — sample up to 8 children, extrapolate if more
      const sample = children.slice(0, 8);
      const subs = await Promise.all(sample.map(c => countUrls(c, depth + 1)));
      const subPages = subs.reduce((a, s) => a + s.pages, 0);
      const subProds = subs.reduce((a, s) => a + s.products, 0);
      const est = subPages ? Math.round(subPages * children.length / sample.length) : 0;
      pages += Math.max(est, subPages);
      products += subProds ? Math.round(subProds * children.length / sample.length) : 0;
      out._smPartial = children.length > sample.length;
    }
    const locs = [...xml.matchAll(/<url>[\s\S]*?<loc>([^<]+)<\/loc>/gi)].map(m => m[1]);
    pages += locs.length;
    products += locs.filter(l => PRODUCT_PATH.test(l)).length;
    // image sitemaps shouldn't count as pages
    if (/<image:image>/i.test(xml) && !locs.length) pages = 0;
    return { pages, products };
  };

  let pages = 0, products = 0;
  for (const sm of smLocs.slice(0, 4)) {
    const c = await countUrls(sm, 0);
    pages += c.pages; products += c.products;
    if (pages > 0) break;
  }
  if (pages > 0) { out.pageCount = pages; out.pagesSource = 'sitemap'; out.productCount = products || null; }
  else {
    // no usable sitemap — count internal links on the homepage as a floor
    const internal = new Set(
      [...html.matchAll(/href=["']([^"'#]+)["']/gi)]
        .map(m => { try { return new URL(m[1], u).href; } catch { return null; } })
        .filter(h => h && h.startsWith(origin) && !/\.(css|js|png|jpe?g|svg|webp|ico|woff2?|xml)(\?|$)/i.test(h))
    );
    if (internal.size) { out.pageCount = internal.size; out.pagesSource = 'links'; out._smPartial = true; }
    out.productCount = [...internal].filter(l => PRODUCT_PATH.test(l)).length || null;
  }
  if (out._smPartial && out.pageCount) out.pageCountApprox = true;
  return out;
}
