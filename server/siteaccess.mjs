// server/siteaccess.mjs — encrypted storage of customer site credentials.
// Customers paste access after payment (WP app password, Shopify app token,
// Joomla API token, FTP/SFTP, or CMS admin) so fixes can be applied for them.
// Credentials are AES-256-GCM encrypted at rest; only the ops endpoint can decrypt.
import crypto from 'node:crypto';
import { q, one } from './db.mjs';

const key = () => crypto.createHash('sha256')
  .update(process.env.ACCESS_ENC_KEY || process.env.ADMIN_KEY || 'rankviper-access-dev-key')
  .digest();

export function encData(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}

export function decData(blob) {
  const b = Buffer.from(blob, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
}

export async function ensureAccessSchema() {
  await q(`CREATE TABLE IF NOT EXISTS site_access (
    id SERIAL PRIMARY KEY,
    order_id uuid REFERENCES orders(id) ON DELETE CASCADE UNIQUE,
    platform text NOT NULL,
    enc text NOT NULL,
    status text NOT NULL DEFAULT 'connected',
    consent_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now())`);
  await q(`ALTER TABLE site_access ADD COLUMN IF NOT EXISTS consent_at timestamptz`).catch(() => {});
}

// field spec per platform — drives the dashboard form AND validation
export const ACCESS_FIELDS = {
  wordpress: [
    { key: 'siteUrl', label: 'WordPress site URL', ph: 'https://yoursite.com', required: true },
    { key: 'username', label: 'WP username', ph: 'admin', required: true },
    { key: 'appPassword', label: 'Application password', ph: 'xxxx xxxx xxxx xxxx xxxx xxxx', required: true,
      hint: 'WP admin → Users → Profile → Application Passwords — create one named "RankViper". Or open yoursite.com/wp-admin/authorize-application.php?app_name=RankViper&success_url=' },
  ],
  shopify: [
    { key: 'shop', label: 'Store domain (.myshopify.com)', ph: 'yourstore.myshopify.com', required: true },
    { key: 'accessToken', label: 'Admin API access token', ph: 'shpat_…', required: true,
      hint: 'Shopify admin → Settings → Apps → Develop apps → create app → scopes: read/write_content, read/write_online_store_pages, read/write_products, read/write_themes → install → copy the Admin API access token.' },
  ],
  joomla: [
    { key: 'siteUrl', label: 'Joomla site URL', ph: 'https://yoursite.com', required: true },
    { key: 'apiToken', label: 'API token', ph: 'your Joomla API token', required: true,
      hint: 'Joomla admin → Users → Manage → your super user → Joomla API Token tab → copy token.' },
  ],
  github: [
    { key: 'repo', label: 'GitHub repository', ph: 'owner/repo-name', required: true },
    { key: 'token', label: 'Fine-grained access token', ph: 'github_pat_…', required: true,
      hint: 'GitHub → Settings → Developer settings → Fine-grained tokens → only this repo → Contents: Read and write. RankViper clones, edits, commits and pushes through it.' },
    { key: 'branch', label: 'Branch (default main)', ph: 'main' },
    { key: 'path', label: 'Site root in repo (if not /)', ph: 'e.g. website/ — leave blank if root' },
  ],
  ghost: [
    { key: 'siteUrl', label: 'Ghost site URL', ph: 'https://yourblog.com', required: true },
    { key: 'adminKey', label: 'Admin API key', ph: 'id:secret', required: true,
      hint: 'Ghost admin → Settings → Integrations → Add custom integration → copy the Admin API Key.' },
  ],
  ftp: [
    { key: 'host', label: 'FTP/SFTP host', ph: 'ftp.yoursite.com', required: true },
    { key: 'port', label: 'Port', ph: '21 or 22' },
    { key: 'user', label: 'Username', ph: 'ftp user', required: true },
    { key: 'password', label: 'Password', ph: 'ftp password', required: true },
    { key: 'webroot', label: 'Site root path (if known)', ph: '/public_html' },
  ],
  other: [
    { key: 'adminUrl', label: 'Admin/login URL', ph: 'https://yoursite.com/admin', required: true },
    { key: 'username', label: 'Login username/email', ph: 'you@site.com', required: true },
    { key: 'password', label: 'Password', ph: 'admin password', required: true },
    { key: 'notes', label: 'Platform + anything we should know', ph: 'e.g. Wix site, custom Laravel app…' },
  ],
};

export async function saveAccess(orderId, platform, fields, consent) {
  await ensureAccessSchema();
  if (!ACCESS_FIELDS[platform]) throw new Error(`unknown platform ${platform}`);
  if (!consent) throw new Error('consent required — you must authorize site access before connecting');
  const missing = ACCESS_FIELDS[platform].filter(f => f.required && !fields?.[f.key]).map(f => f.label);
  if (missing.length) throw new Error('required: ' + missing.join(', '));
  const clean = {};
  for (const f of ACCESS_FIELDS[platform]) if (fields[f.key]) clean[f.key] = String(fields[f.key]).slice(0, 500);
  await q(
    `INSERT INTO site_access (order_id, platform, enc, consent_at) VALUES ($1,$2,$3,now())
     ON CONFLICT (order_id) DO UPDATE SET platform=$2, enc=$3, status='connected', consent_at=now(), updated_at=now()`,
    [orderId, platform, encData(clean)]);
}

// ——— live credential verification ————————————————————————————————
// Actually touches the platform before we claim "connected". Returns
// {ok:true, detail} or {ok:false, reason, fix} — the fix text is shown
// to the customer under the retry button.
export async function testAccess(platform, f) {
  const T = 12000;
  try {
    if (platform === 'wordpress') {
      const base = String(f.siteUrl).replace(/\/+$/, '');
      const r = await fetch(`${base}/wp-json/wp/v2/users/me`, {
        headers: { Authorization: 'Basic ' + Buffer.from(`${f.username}:${f.appPassword}`).toString('base64') },
        signal: AbortSignal.timeout(T) });
      if (r.status === 200) return { ok: true, detail: `WordPress API verified — authenticated as ${(await r.json()).name || f.username}` };
      if (r.status === 401 || r.status === 403) return { ok: false, reason: 'WordPress rejected the credentials (HTTP ' + r.status + ')', fix: 'Regenerate the application password in WP admin → Users → Profile → Application Passwords. Make sure the username matches exactly.' };
      if (r.status === 404) return { ok: false, reason: 'WordPress REST API not found at ' + base, fix: 'Check the site URL is the WordPress root (not /blog/ or a subpage), and that permalinks are enabled (Settings → Permalinks).' };
      return { ok: false, reason: `WordPress returned HTTP ${r.status}`, fix: 'The site may be blocking API access — check for security plugins (Wordfence/iThemes) that disable the REST API.' };
    }
    if (platform === 'shopify') {
      const shop = String(f.shop).replace(/^https?:\/\//, '').replace(/\/+$/, '');
      const r = await fetch(`https://${shop}/admin/api/2024-01/shop.json`, {
        headers: { 'X-Shopify-Access-Token': f.accessToken }, signal: AbortSignal.timeout(T) });
      if (r.status === 200) return { ok: true, detail: `Shopify verified — ${(await r.json()).shop?.name || shop}` };
      if (r.status === 401) return { ok: false, reason: 'Shopify rejected the access token', fix: 'Copy the Admin API access token again: Shopify admin → Settings → Apps → Develop apps → your app → API credentials.' };
      if (r.status === 404) return { ok: false, reason: 'Store not found at ' + shop, fix: 'Use the .myshopify.com domain exactly as shown in your Shopify admin URL.' };
      return { ok: false, reason: `Shopify returned HTTP ${r.status}`, fix: 'Check the app is installed (not just created) and has content/pages/products scopes enabled.' };
    }
    if (platform === 'joomla') {
      const base = String(f.siteUrl).replace(/\/+$/, '');
      const r = await fetch(`${base}/api/index.php/v1/users?limit=1`, {
        headers: { Authorization: 'Bearer ' + f.apiToken }, signal: AbortSignal.timeout(T) });
      if (r.status === 200) return { ok: true, detail: 'Joomla API verified — token works' };
      if (r.status === 401 || r.status === 403) return { ok: false, reason: 'Joomla rejected the API token', fix: 'Joomla admin → Users → your super user → Joomla API Token tab → copy the token again.' };
      if (r.status === 404) return { ok: false, reason: 'Joomla API not found at ' + base, fix: 'Joomla 4+ required — make sure "Web Services" is enabled and the URL is the site root.' };
      return { ok: false, reason: `Joomla returned HTTP ${r.status}`, fix: 'Check the API plugin is enabled (System → Plugins → Web Services).' };
    }
    if (platform === 'ghost') {
      const [id, secret] = String(f.adminKey).split(':');
      const base = String(f.siteUrl).replace(/\/+$/, '');
      const { createHmac } = await import('node:crypto');
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', kid: id, typ: 'JWT' })).toString('base64url');
      const now = Math.floor(Date.now() / 1000);
      const payload = Buffer.from(JSON.stringify({ iat: now, exp: now + 300, aud: '/admin/' })).toString('base64url');
      const sig = createHmac('sha256', Buffer.from(secret, 'hex')).update(`${header}.${payload}`).digest('base64url');
      const r = await fetch(`${base}/ghost/api/admin/site/`, {
        headers: { Authorization: `Ghost ${header}.${payload}.${sig}` }, signal: AbortSignal.timeout(T) });
      if (r.status === 200) return { ok: true, detail: `Ghost verified — ${(await r.json()).site?.title || base}` };
      if (r.status === 401 || r.status === 403) return { ok: false, reason: 'Ghost rejected the Admin API key', fix: 'Ghost admin → Settings → Integrations → your custom integration → copy the Admin API Key (format id:secret, not the Content API key).' };
      if (r.status === 404) return { ok: false, reason: 'Ghost API not found at ' + base, fix: 'Use the site root URL — the Ghost admin panel lives at ' + base + '/ghost.' };
      return { ok: false, reason: `Ghost returned HTTP ${r.status}`, fix: 'Check the site is self-hosted Ghost 4+ or Ghost(Pro) with custom integrations enabled.' };
    }
    if (platform === 'github') {
      const r = await fetch(`https://api.github.com/repos/${f.repo}`, {
        headers: { Authorization: 'Bearer ' + f.token, 'User-Agent': 'RankViper', Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(T) });
      if (r.status === 200) {
        const j = await r.json();
        if (j.permissions && j.permissions.push === false)
          return { ok: false, reason: 'Token can read the repo but cannot push', fix: 'Recreate the fine-grained token with Contents: Read and write permission for ' + f.repo + '.' };
        return { ok: true, detail: `GitHub verified — ${f.repo}${j.default_branch ? ' (default branch: ' + j.default_branch + ')' : ''}` };
      }
      if (r.status === 401) return { ok: false, reason: 'GitHub rejected the token', fix: 'Create a fresh fine-grained token: GitHub → Settings → Developer settings → Fine-grained tokens → select ' + f.repo.split('/')[1] + ' → Contents: Read and write. The token must be created on an account that can see the repo.' };
      if (r.status === 404) {
        // distinguish "repo name wrong" from "private repo, token scoped wrong" —
        // probe without auth; 200 means it exists and the token can't see it
        const pub = await fetch(`https://api.github.com/repos/${f.repo}`, {
          headers: { 'User-Agent': 'RankViper', Accept: 'application/vnd.github+json' },
          signal: AbortSignal.timeout(T) }).catch(() => null);
        if (pub?.status === 200)
          return { ok: false, reason: `Repository ${f.repo} exists but your token can't see it`, fix: 'The token was likely created on the wrong GitHub account or scoped to a different repo. Create the fine-grained token on the account that OWNS ' + f.repo + ' (Settings → Developer settings → Fine-grained tokens → Repository access → only ' + f.repo + ' → Contents: Read and write).' };
        return { ok: false, reason: `Repository ${f.repo} not found — check the name, or it's private`, fix: 'Format is owner/repo-name exactly as in your GitHub URL (e.g. mycompany/my-site). If the repo is private, the token must be created on an account with access — GitHub hides private repos it can\'t see, which shows up as "not found".' };
      }
      return { ok: false, reason: `GitHub returned HTTP ${r.status}`, fix: 'Rate limited or GitHub is down — try again in a minute.' };
    }
    if (platform === 'ftp') {
      // real FTP handshake on a raw socket: banner → USER → 331 → PASS → 230
      const { Socket } = await import('node:net');
      const port = parseInt(f.port || '21', 10);
      const reply = await new Promise((resolve, reject) => {
        const s = new Socket(); let buf = '', stage = 0;
        const done = (ok, msg) => { try { s.destroy(); } catch {} resolve({ ok, msg }); };
        s.setTimeout(T, () => done(false, 'connection timed out'));
        s.on('error', e => done(false, e.code === 'ECONNREFUSED' ? `nothing listening on ${f.host}:${port}` : e.message));
        s.on('data', d => {
          buf += d.toString();
          if (!buf.includes('\n')) return;
          const code = parseInt(buf.slice(0, 3), 10);
          const line = buf.trim(); buf = '';
          if (stage === 0 && code === 220) { stage = 1; s.write(`USER ${f.user}\r\n`); }
          else if (stage === 0) return done(false, `Unexpected FTP banner: ${line}`);
          else if (stage === 1 && code === 331) { stage = 2; s.write(`PASS ${f.password}\r\n`); }
          else if (stage === 1) return done(false, `FTP rejected username: ${line}`);
          else if (stage === 2 && code === 230) return done(true, 'FTP login verified — credentials accepted');
          else if (stage === 2 && code === 530) return done(false, 'FTP login failed — wrong username or password');
          else if (stage === 2) return done(false, `FTP responded: ${line}`);
        });
        s.connect(port, f.host);
      });
      if (reply.ok) return { ok: true, detail: reply.msg + (f.webroot ? ` — will work in ${f.webroot}` : '') };
      return { ok: false, reason: reply.msg, fix: port === 21 ? 'Check host/port (21 = FTP, 22 = SFTP — pick 22 if your host uses SFTP). In cPanel → FTP Accounts, confirm the user exists.' : 'For SFTP, RankViper connects at job time — if port ' + port + ' is right, check the username/password with your host.' };
    }
    if (platform === 'other') {
      if (!/^https?:\/\//.test(f.adminUrl || '')) return { ok: false, reason: 'Admin URL must start with https://', fix: 'Paste the full admin login URL including https://' };
      const r = await fetch(f.adminUrl, { redirect: 'manual', signal: AbortSignal.timeout(T) }).catch(e => ({ status: 0, _err: e.message }));
      if (r.status === 0) return { ok: false, reason: 'Could not reach ' + f.adminUrl + ' — ' + (r._err || 'unreachable'), fix: 'Check the URL is correct and the admin panel is publicly reachable (no IP allow-list blocking us).' };
      return { ok: true, detail: `Admin panel reachable (HTTP ${r.status}) — RankViper will use it to log in and work` };
    }
    return { ok: true, detail: 'saved' };
  } catch (e) {
    return { ok: false, reason: e.message.slice(0, 200), fix: 'Check the details and try again — if it keeps failing, use the admin-login option at the bottom.' };
  }
}

// looks-like-broken-credentials — job errors matching this flip the
// connection to 'stale' and email the customer once
const AUTH_RE = /\b401\b|\b403\b|\b530\b|unauthoriz|forbidden|authentication fail|auth fail|login fail|invalid (token|password|credential|api key)|token expired|permission denied/i;

export const looksLikeAuthFailure = s => AUTH_RE.test(String(s || ''));

// flip a connection to 'stale' + notify the customer (once — the status
// change itself is the re-send guard; reconnecting resets it)
export async function flagStaleAccess(orderId, reason) {
  await ensureAccessSchema();
  const row = await one(`SELECT platform, status FROM site_access WHERE order_id=$1`, [orderId]);
  if (!row || row.status === 'stale') return;
  const r = await q(`UPDATE site_access SET status='stale', updated_at=now() WHERE order_id=$1 AND status<>'stale'`, [orderId]);
  if (!r.rowCount) return;
  const order = await one(`SELECT public_id, email, site_url FROM orders WHERE id=$1`, [orderId]);
  if (order?.email) {
    const { sendReconnectEmail } = await import('./mail.mjs');
    await sendReconnectEmail({ email: order.email, publicId: order.public_id, platform: row.platform, reason }).catch(e => console.error('[mail] reconnect:', e.message));
  }
}

// disconnect = real revocation: credentials are deleted, not flagged
export async function revokeAccess(orderId) {
  await ensureAccessSchema();
  await q(`DELETE FROM site_access WHERE order_id=$1`, [orderId]);
}

// masked status for the customer dashboard — never returns secrets
export async function accessStatus(orderId) {
  await ensureAccessSchema();
  const row = await one('SELECT platform, status, updated_at FROM site_access WHERE order_id=$1', [orderId]);
  return row ? { connected: true, platform: row.platform, status: row.status, updatedAt: row.updated_at } : { connected: false };
}

// full credentials — ops only (behind OPS_KEY)
export async function opsAccess(orderId) {
  await ensureAccessSchema();
  const row = await one('SELECT platform, enc, status FROM site_access WHERE order_id=$1', [orderId]);
  return row ? { platform: row.platform, status: row.status, fields: decData(row.enc) } : null;
}
