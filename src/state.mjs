import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const STATE_FILE = path.join(ROOT, 'submissions.json');

export function loadJSON(relPath, fallback = null) {
  const p = path.join(ROOT, relPath);
  if (!fs.existsSync(p)) return fallback;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function loadDirectories() {
  const dirs = loadJSON('directories.json', []);
  return dirs.filter(d => d && d.domain && d.name);
}

export function loadKit(siteId) {
  const kit = loadJSON(`kits/${siteId}.json`);
  if (!kit) throw new Error(`No kit found at kits/${siteId}.json`);
  return kit;
}

export function loadState(siteId) {
  const all = loadJSON('submissions.json', {});
  return all[siteId] || {};
}

export function saveEntry(siteId, dirName, entry) {
  const all = loadJSON('submissions.json', {});
  all[siteId] = all[siteId] || {};
  all[siteId][dirName] = { ...(all[siteId][dirName] || {}), ...entry, updatedAt: new Date().toISOString() };
  fs.writeFileSync(STATE_FILE, JSON.stringify(all, null, 2));
}

// Deterministic per-directory password: recoverable, stored nowhere else.
// signupEmail: kit.contact.signupEmailMode = "plus" (contact+dir@domain, needs
// plus-addressing on your mail host) | "plain" (contact@domain) | literal address.
export function credsFor(siteId, dirName, kit) {
  const secret = process.env.DL_SECRET || 'directory-launcher-default-secret';
  const hash = crypto.createHmac('sha256', secret).update(`${siteId}:${dirName}`).digest('base64url');
  // 14 chars with upper/lower/digit/symbol — fits sites that cap at 15/16.
  // passwordLegacy: the 18-char form used for accounts created before.
  const password = 'Dl!' + hash.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10) + '9';
  const passwordLegacy = 'Dl!' + hash.slice(0, 14) + '9';
  const mode = kit.contact.signupEmailMode || 'plain';
  // Our mailbox (catch-all) receives every confirmation — never the customer's.
  const base = process.env.DL_SIGNUP_EMAIL || kit.contact.email;
  const [local, domain] = base.split('@');
  const tag = `${siteId.toString().replace(/[^a-z0-9]/gi, '').slice(0, 6)}${dirName.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24)}`;
  // "unique": signup-<site>-<dir>@<domain> — a distinct mailbox identity per
  // site per directory (catch-all delivers them all). No '+' — many signup
  // forms reject it in email validation. Solves two real problems:
  //   1. directory-side account collisions when multiple customers register
  //   2. confirmation routing — each dir's mail goes to its own address
  const slug = s => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 24);
  const siteSlug = slug(kit.name) || 'site';
  const dirSlug = slug(dirName) || 'dir';
  const uhash = hash.replace(/[^a-z0-9]/g, '').slice(0, 4);
  const signupEmail = mode === 'unique' ? `${local}-${siteSlug}-${dirSlug}-${uhash}@${domain}`
    : mode === 'plus' ? `${local}+${tag}@${domain}`
    : mode === 'plain' ? base : mode;
  // Username: site slug; usernameAlt has a deterministic suffix for
  // "username already taken" retries — same dir always regenerates it.
  const uname = (kit.name || 'brand').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18) || 'brand';
  const usuffix = hash.replace(/[^a-z0-9]/g, '').slice(-4);
  const passwordTries = [...new Set([password, passwordLegacy, passwordLegacy.slice(0, 15)])];
  return { email: kit.contact.email, signupEmail, password, passwordLegacy, passwordTries, username: uname, usernameAlt: uname + usuffix };
}
