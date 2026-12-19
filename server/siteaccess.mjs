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
      hint: 'GitHub → Settings → Developer settings → Fine-grained tokens → only this repo → Contents: Read and write. Devin clones, edits, commits and pushes through it.' },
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
