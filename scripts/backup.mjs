// scripts/backup.mjs — full-site backup to the PRIVATE rankviper-backup repo.
// The code repo is public, so nothing secret lives there. This packs
// everything a crash would destroy into a private repo: secrets, tunnel
// credentials, customer proof screenshots, playbooks, devin auth.
// Neon Postgres is already safe in the cloud — not duplicated here.
//
// Run:  node scripts/backup.mjs
// Sched: daily via Task Scheduler (RankViper-Backup).
// Restore: see BACKUP.md inside the backup repo.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HOME = os.homedir();
const APP = 'C:\\Users\\HPBP\\Documents\\GitHub\\rankviper';
const BACKUP_DIR = path.join(HOME, 'rankviper-backup');
const REPO_URL = 'https://github.com/bonesonfire11-alt/rankviper-backup.git';

// [source path (absolute), destination inside backup repo]
const FILES = [
  ['.env', 'app/.env'],
  ['playbooks.json', 'app/playbooks.json'],
  ['submissions.json', 'app/submissions.json'],
  ['start-services.bat', 'app/start-services.bat'],
  [path.join(HOME, '.cloudflared', 'config.yml'), 'cloudflared/config.yml'],
  [path.join(HOME, '.cloudflared', 'cert.pem'), 'cloudflared/cert.pem'],
  [path.join(HOME, 'AppData', 'Roaming', 'devin', 'credentials.toml'), 'devin/credentials.toml'],
];
const DIRS = [
  ['runs', 'app/runs'],           // customer proof screenshots — irreplaceable
  ['kits', 'app/kits'],           // generated launch kits
  ['data', 'app/data'],
  ['sessions', 'app/sessions'],   // directory login sessions
];

const git = (...args) => execFileSync('git', args, { cwd: BACKUP_DIR, stdio: 'pipe' }).toString().trim();

// cloudflared credential JSON — filename is the tunnel id
const cfDir = path.join(HOME, '.cloudflared');
for (const f of fs.existsSync(cfDir) ? fs.readdirSync(cfDir) : []) {
  if (f.endsWith('.json')) FILES.push([path.join(cfDir, f), `cloudflared/${f}`]);
}

fs.mkdirSync(BACKUP_DIR, { recursive: true });
if (!fs.existsSync(path.join(BACKUP_DIR, '.git'))) {
  execFileSync('git', ['init'], { cwd: BACKUP_DIR });
  try { git('remote', 'add', 'origin', REPO_URL); } catch {}
}

let copied = 0, skipped = [];
for (const [src, dst] of FILES) {
  const s = src.startsWith('.') || !path.isAbsolute(src) ? path.join(APP, src) : src;
  if (!fs.existsSync(s)) { skipped.push(src); continue; }
  const d = path.join(BACKUP_DIR, dst);
  fs.mkdirSync(path.dirname(d), { recursive: true });
  // dest may exist read-only from a prior run (cloudflared creds carry the
  // read-only attribute) — clear it before overwriting
  try { fs.chmodSync(d, 0o666); } catch {}
  fs.copyFileSync(s, d);
  try { fs.chmodSync(d, 0o666); } catch {}
  copied++;
}
for (const [src, dst] of DIRS) {
  const s = path.join(APP, src);
  if (!fs.existsSync(s)) { skipped.push(src + '/'); continue; }
  fs.cpSync(s, path.join(BACKUP_DIR, dst), { recursive: true });
  copied++;
}

// manifest: when + what + which code commit this pairs with
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: APP }).toString().trim();
let headCount = '0';
try { headCount = git('rev-list', '--count', 'HEAD') || '0'; } catch {}
fs.writeFileSync(path.join(BACKUP_DIR, 'MANIFEST.json'), JSON.stringify({
  backedUpAt: new Date().toISOString(),
  codeCommit: head,
  machine: os.hostname(),
  files: copied,
}, null, 2));

fs.writeFileSync(path.join(BACKUP_DIR, 'BACKUP.md'), `# RankViper backup — restore on a new machine

Pairs with code commit \`${head.slice(0, 7)}\` of github.com/bonesonfire11-alt/rankviper.
The database is Neon Postgres — it lives in the cloud, nothing to restore.

## Restore steps
1. Install Node 20+, Git, cloudflared.
2. \`git clone https://github.com/bonesonfire11-alt/rankviper.git\` → any folder.
3. Copy this backup's \`app/*\` into that folder (puts back .env, playbooks, runs/, kits/, sessions/).
4. \`npm ci --omit=dev && npx playwright install --with-deps chromium\`
5. Copy \`cloudflared/*\` → \`%USERPROFILE%\\.cloudflared\\\` (config.yml, cert.pem, the tunnel-id JSON).
6. \`cloudflared service install\` then \`cloudflared tunnel run rankviper\` — rankviper.com comes back.
7. Start the app: \`start-services.bat\` (or \`node server/api.mjs\` + \`node server/worker.mjs\`).
8. For the fix/article runner: install Devin CLI, \`devin auth login\`, copy \`devin/credentials.toml\` → \`%APPDATA%\\devin\\\`, run \`node tools/fixrunner.mjs\`.
`);

git('add', '-A');
try {
  git('commit', '-m', `backup ${new Date().toISOString().slice(0, 16).replace('T', ' ')} — ${copied} items, code@${head.slice(0, 7)}`);
} catch { console.log('[backup] nothing new to commit'); }
try {
  git('push', '-u', 'origin', 'HEAD:main');
  console.log(`[backup] pushed — ${copied} items (commit #${+headCount + 1}), skipped: ${skipped.join(', ') || 'none'}`);
} catch (e) {
  console.error('[backup] push failed:', e.message);
  process.exit(1);
}
