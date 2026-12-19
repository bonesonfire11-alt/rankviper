// server/auth.mjs — real user accounts: email+password, session cookie.
// Sessions are sha256-hashed tokens in the sessions table (30d expiry).
// Claim flow: an email that already has orders but no password gets a
// verification link by email first — nobody can claim a stranger's orders.
import crypto from 'node:crypto';
import { pool, q, one } from './db.mjs';

const SESSION_DAYS = 30;
const hashTok = t => crypto.createHash('sha256').update(t).digest('hex');
const scrypt = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');

export const hashPassword = pw => {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${scrypt(pw, salt)}`;
};
export const checkPassword = (pw, stored) => {
  const [scheme, salt, hash] = (stored || '').split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  return crypto.timingSafeEqual(Buffer.from(scrypt(pw, salt)), Buffer.from(hash));
};

export async function createSession(customerId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await q(`INSERT INTO sessions (token_hash, customer_id, expires_at)
           VALUES ($1,$2, now() + make_interval(days => ${SESSION_DAYS}))`,
        [hashTok(token), customerId]);
  return token;
}

const SECURE = /^https:/.test(process.env.PUBLIC_BASE_URL || '');
export const sessionCookie = token =>
  `rv_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${SECURE ? '; Secure' : ''}`;

// Attach req.customer when the rv_session cookie maps to a live session.
export async function sessionCustomer(req) {
  const m = /(?:^|;\s*)rv_session=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const row = await one(
    `SELECT c.id, c.email, c.name, c.phone, c.created_at, s.id AS session_id FROM sessions s
     JOIN customers c ON c.id=s.customer_id
     WHERE s.token_hash=$1 AND s.expires_at > now()`, [hashTok(m[1])]);
  return row || null;
}

export async function destroySession(req) {
  const m = /(?:^|;\s*)rv_session=([^;]+)/.exec(req.headers.cookie || '');
  if (m) await q(`DELETE FROM sessions WHERE token_hash=$1`, [hashTok(m[1])]);
}

// --- register: new email → create account; existing+password → error;
// existing without password (ordered before accounts) → email claim link.
export async function register({ email, password, sendClaim }) {
  email = email.trim().toLowerCase();
  const cust = await one(`SELECT id, password_hash FROM customers WHERE email=$1`, [email]);
  if (cust?.password_hash) return { error: 'already registered — sign in' };
  if (cust) {
    // exists from a prior order → must prove inbox ownership before takeover
    const token = crypto.randomBytes(24).toString('base64url');
    await q(`INSERT INTO claim_tokens (token_hash, customer_id, password_hash, expires_at)
             VALUES ($1,$2,$3, now() + interval '1 day')`,
            [hashTok(token), cust.id, hashPassword(password)]);
    await sendClaim(token);
    return { claimSent: true };
  }
  const row = await one(`INSERT INTO customers (email, password_hash) VALUES ($1,$2) RETURNING id`,
    [email, hashPassword(password)]);
  return { customerId: row.id };
}

// Claim link clicked: set the password, burn the token, return customer id.
export async function consumeClaim(token) {
  const row = await one(
    `DELETE FROM claim_tokens WHERE token_hash=$1 AND expires_at > now()
     RETURNING customer_id, password_hash`, [hashTok(token)]);
  if (!row) return null;
  await q(`UPDATE customers SET password_hash=$2 WHERE id=$1`, [row.customer_id, row.password_hash]);
  return row.customer_id;
}

// --- auto-provision on payment: give order-only customers (no password) a
// real account and hand back the generated password to mail out. Existing
// account-holders get {created:false} — we never expose or reset their hash.
export async function provisionAccount(email) {
  email = email.trim().toLowerCase();
  const cust = await one(`SELECT id, password_hash FROM customers WHERE email=$1`, [email]);
  if (!cust || cust.password_hash) return { created: false };
  // readable-but-random: 3 chunks of consonant/vowel pairs + digits
  const c = 'bcdfghjkmnpqrstvwxz', v = 'aeiou';
  const chunk = () => c[Math.random() * c.length | 0] + v[Math.random() * v.length | 0] + c[Math.random() * c.length | 0] + v[Math.random() * v.length | 0];
  const password = `${chunk()}-${chunk()}-${Math.random() * 900 + 100 | 0}`;
  await q(`UPDATE customers SET password_hash=$2 WHERE id=$1 AND password_hash IS NULL`, [cust.id, hashPassword(password)]);
  return { created: true, password };
}

// --- password reset: mail a token → /reset page sets a new password
export async function createReset(email) {
  const cust = await one(`SELECT id FROM customers WHERE email=$1 AND password_hash IS NOT NULL`,
    [email.trim().toLowerCase()]);
  if (!cust) return false; // don't reveal whether account exists
  const token = crypto.randomBytes(24).toString('base64url');
  await q(`INSERT INTO claim_tokens (token_hash, customer_id, password_hash, expires_at)
           VALUES ($1,$2,'RESET', now() + interval '1 hour')`,
          [hashTok(token), cust.id]);
  return token;
}

export async function consumeReset(token, newPassword) {
  const row = await one(
    `DELETE FROM claim_tokens WHERE token_hash=$1 AND password_hash='RESET' AND expires_at > now()
     RETURNING customer_id`, [hashTok(token)]);
  if (!row) return null;
  await q(`UPDATE customers SET password_hash=$2 WHERE id=$1`, [row.customer_id, hashPassword(newPassword)]);
  await q(`DELETE FROM sessions WHERE customer_id=$1`, [row.customer_id]); // kill old sessions
  return row.customer_id;
}

export async function login({ email, password }) {
  const cust = await one(`SELECT id, password_hash FROM customers WHERE email=$1`, [email.trim().toLowerCase()]);
  if (!cust?.password_hash || !checkPassword(password, cust.password_hash)) return null;
  return createSession(cust.id);
}

export async function customerOrders(customerId) {
  return q(
    `SELECT o.public_id, o.sku, o.status, o.amount_cents, o.directories_count, o.billing_interval, o.created_at,
            s.url AS site_url, s.name AS site_name,
            (SELECT count(*) FILTER (WHERE st.status='live') FROM submissions st WHERE st.order_id=o.id)::int AS live_count
     FROM orders o JOIN sites s ON s.id=o.site_id
     WHERE o.customer_id=$1 ORDER BY o.created_at DESC`, [customerId]);
}

export async function customerReports(email) {
  return q(`SELECT public_id, url, score, auth_score, created_at FROM leads
            WHERE email=$1 AND audit IS NOT NULL ORDER BY created_at DESC LIMIT 20`, [email]);
}
