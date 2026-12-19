// tools/test-publishers.mjs — end-to-end test of the four CMS publishers in
// contentengine.mjs: Shopify Admin API, Joomla 4+ API, webhook, WordPress.
// Real HTTP mock for Joomla/WP/webhook; Shopify's https:// URL is intercepted
// by patching fetch (the Admin API URL is hardcoded — a mock can't stand in
// for it without a TLS cert, so we assert the request shape instead).
// Run: node tools/test-publishers.mjs
import http from 'node:http';

const { publishShopify, publishJoomla, publishWordPress, publishWebhook } =
  await import('../server/contentengine.mjs');

const article = { id: 'a1', keyword: 'test kw' };
const written = {
  title: 'The Test Article', html: '<p>body</p>', slug: 'the-test-article',
  metaDescription: 'a meta description', schemaJson: [{ '@type': 'Article' }],
};

let pass = true;
const check = (name, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!ok) pass = false; };

// ── Shopify: patch fetch, capture request ──
{
  const orig = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, opts = {}) => {
    seen.push(`${opts.method || 'GET'} ${url}`);
    if (String(url).endsWith('/blogs.json'))
      return new Response(JSON.stringify({ blogs: [{ id: 11, handle: 'news' }] }), { status: 200 });
    if (String(url).includes('/articles.json')) {
      const body = JSON.parse(opts.body);
      return new Response(JSON.stringify({ article: { id: 55, handle: body.article.handle, title: body.article.title, published: body.article.published } }), { status: 201 });
    }
    return new Response('{}', { status: 404 });
  };
  const site = { creds: { shop: 'mystore.myshopify.com', accessToken: 'shpat_x' }, domain: 'mystore.test', review_mode: 'publish' };
  const r = await publishShopify(site, article, written);
  globalThis.fetch = orig;
  check('shopify hits blogs then articles', seen[0].includes('/blogs.json') && seen[1].includes('/blogs/11/articles.json'), seen.join(' | '));
  check('shopify published link', r.link === 'https://mystore.myshopify.com/blogs/news/the-test-article' && r.postId === 55 && r.status === 'publish', JSON.stringify(r));
  // draft mode
  globalThis.fetch = async (url, opts = {}) => {
    if (String(url).endsWith('/blogs.json')) return new Response(JSON.stringify({ blogs: [{ id: 11, handle: 'news' }] }), { status: 200 });
    const body = JSON.parse(opts.body || '{}');
    return new Response(JSON.stringify({ article: { id: 56, handle: body.article?.handle, published: body.article?.published } }), { status: 201 });
  };
  const rd = await publishShopify({ ...site, review_mode: 'draft' }, article, written);
  globalThis.fetch = orig;
  check('shopify draft mode → unpublished article', rd.status === 'draft', JSON.stringify(rd));
}

// ── Joomla + WP + webhook: real HTTP mock ──
const reqs = [];
const joomla = { articles: [] };
const wp = { posts: [] };
const hooks = [];
const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const body = await new Promise(r => { let b = ''; req.on('data', c => b += c); req.on('end', () => r(b)); });
  reqs.push(`${req.method} ${u.pathname}`);
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  // Joomla 4+: POST /api/index.php/v1/content/articles
  if (u.pathname === '/api/index.php/v1/content/articles' && req.method === 'POST') {
    if (!(req.headers.authorization || '').startsWith('Bearer ')) return send(401, { errors: [{ title: 'no token' }] });
    const j = JSON.parse(body);
    const rec = { id: '9', ...j };
    joomla.articles.push(rec);
    return send(200, { data: { id: '9', type: 'articles', attributes: j } });
  }
  // WP publish: POST /wp-json/wp/v2/posts (form-encoded)
  if (u.pathname === '/wp-json/wp/v2/posts' && req.method === 'POST') {
    if (!(req.headers.authorization || '').startsWith('Basic ')) return send(401, { message: 'no auth' });
    const p = Object.fromEntries(new URLSearchParams(body));
    wp.posts.push(p);
    return send(201, { id: 42, link: `http://site.test/${p.slug}`, status: p.status });
  }
  // webhook
  if (u.pathname === '/hook' && req.method === 'POST') { hooks.push(JSON.parse(body)); return send(200, { ok: true }); }
  return send(404, { message: 'no route' });
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

const rJ = await publishJoomla({ creds: { siteUrl: base, apiToken: 'tok', catid: '7' }, review_mode: 'publish' }, article, written);
check('joomla article posted', joomla.articles.length === 1 && joomla.articles[0].title === 'The Test Article' && joomla.articles[0].catid === 7 && joomla.articles[0].state === 1, JSON.stringify(joomla.articles[0] || {}));
check('joomla returns link+id', rJ.postId === '9' && rJ.status === 'publish', JSON.stringify(rJ));
const rJd = await publishJoomla({ creds: { siteUrl: base, apiToken: 'tok' }, review_mode: 'draft' }, article, written);
check('joomla draft → state 0', joomla.articles[1].state === 0 && rJd.status === 'draft', JSON.stringify(rJd));

const rW = await publishWordPress({ wp_url: base, wp_user: 'u', wp_app_password: 'p', review_mode: 'publish' }, article, written);
check('wp post published', wp.posts.length === 1 && wp.posts[0].status === 'publish' && wp.posts[0].slug === 'the-test-article', JSON.stringify(wp.posts[0]?.status));
check('wp schema appended to content', (wp.posts[0].content || '').includes('application/ld+json'));
check('wp returns link', rW.link === 'http://site.test/the-test-article' && rW.postId === 42, JSON.stringify(rW));

const rH = await publishWebhook({ webhook_url: `${base}/hook` }, article, written);
check('webhook payload shape', hooks.length === 1 && hooks[0].slug === 'the-test-article' && hooks[0].schema, JSON.stringify(hooks[0] && Object.keys(hooks[0])));
check('webhook → publish', rH.status === 'publish', JSON.stringify(rH));

srv.close();
console.log('\n' + (pass ? 'ALL PASS' : 'FAILURES PRESENT'));
process.exit(pass ? 0 : 1);
