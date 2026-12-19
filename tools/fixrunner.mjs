// tools/fixrunner.mjs — the agent lane of the site fixer.
// Polls rankviper.com for queued fix jobs (the ones the WP auto-fixer can't do:
// FTP/theme edits, robots.txt, llms.txt, Shopify/Joomla, custom sites) and
// hands each to `devin -p` — your Devin subscription does the actual fix in a
// scratch directory here. Results post back; the site re-verifies afterwards.
//
// Run it:  node tools/fixrunner.mjs
// Env:     FIX_SERVER (default https://rankviper.com), OPS_KEY or ADMIN_KEY
// Needs:   `devin` CLI installed + logged in on this machine.
//
// Safety: the prompt carries site credentials — keep this runner on a machine
// you control, never on shared infra. Jobs run in runs/fixjobs/<id>/ only.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import 'dotenv/config';

const SERVER = (process.env.FIX_SERVER || 'https://rankviper.com').replace(/\/+$/, '');
const KEY = process.env.OPS_KEY || process.env.ADMIN_KEY;
const POLL_MS = +(process.env.FIX_POLL_MS || 30000);
const JOB_ROOT = path.join(process.cwd(), 'runs', 'fixjobs');
const TIMEOUT_MS = +(process.env.FIX_JOB_TIMEOUT_MS || 20 * 60_000);

if (!KEY) { console.error('Set OPS_KEY or ADMIN_KEY in .env first'); process.exit(1); }

const headers = { 'x-ops-key': KEY, 'x-admin-key': KEY };

async function claimJob() {
  const r = await fetch(`${SERVER}/api/ops/fix/job`, { headers }).then(r => r.json()).catch(() => null);
  return r?.job || null;
}

async function report(id, ok, result, payload) {
  await fetch(`${SERVER}/api/ops/fix/job/${id}/done`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ok, result, payload }),
  }).catch(() => {});
}

// content jobs instruct devin to write article.json in the scratch dir —
// pull it back as the structured payload; stdout is just the chat log
function readPayload(dir) {
  for (const f of ['article.json', 'keywords.json', 'variants.json', 'OUTPUT.json', 'output.json']) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) {
      const t = fs.readFileSync(p, 'utf8').trim();
      if (t.length > 50) return t;
    }
  }
  return null;
}

// devin -p "<prompt>" in a scratch dir — the agent does the fix, we keep the tail.
// FIX_MODEL pins the model (default swe — free-tier on Devin plans); override
// per environment, e.g. FIX_MODEL=swe-2.1 or opus for harder jobs.
const FIX_MODEL = process.env.FIX_MODEL || 'swe';
// devin CLI: on PATH if installed globally, else the copy bundled with the
// Devin desktop app (Windows path shown — macOS/Linux installs put it on PATH)
const DEVIN_FALLBACK = `${process.env.LOCALAPPDATA || ''}\\Programs\\Devin\\resources\\app\\extensions\\windsurf\\devin\\bin\\devin.exe`;
const DEVIN_BIN = process.env.DEVIN_BIN || (fs.existsSync(DEVIN_FALLBACK) ? DEVIN_FALLBACK : 'devin');
function runDevin(prompt, dir) {
  return new Promise(resolve => {
    const args = ['-p', '--model', FIX_MODEL, '--respect-workspace-trust', 'false', '--', prompt];
    const child = execFile(DEVIN_BIN, args, { cwd: dir, timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const out = ((stdout || '') + '\n' + (stderr || '')).trim();
        if (err && !out) return resolve({ ok: false, result: `devin exited: ${err.message}` });
        resolve({ ok: !err, result: out.slice(-4000) });
      });
    child.on('error', e => resolve({ ok: false, result: `devin not found: ${e.message} — install devin CLI on this machine` }));
  });
}

// github-connected jobs: prompt carries "GIT: clone=<url> branch=<b>" — the
// runner clones the customer's repo into the scratch dir so the agent edits,
// commits and pushes against the real codebase
function gitSpec(prompt) {
  const m = /GIT:\s*clone=(\S+)\s+branch=(\S+)/.exec(prompt || '');
  return m ? { url: m[1], branch: m[2] } : null;
}
function cloneRepo(spec, dir) {
  return new Promise(resolve => {
    execFile('git', ['clone', '--depth', '1', '--branch', spec.branch, spec.url, dir],
      { timeout: 180000 }, err => resolve(!err));
  });
}

async function tick() {
  const job = await claimJob();
  if (!job) return;
  const dir = path.join(JOB_ROOT, String(job.id));
  fs.mkdirSync(dir, { recursive: true });
  console.log(`[fixrunner] job ${job.id} (${job.kind || 'fix'}): ${job.label}`);
  fs.writeFileSync(path.join(dir, 'PROMPT.txt'), job.prompt);
  const spec = gitSpec(job.prompt);
  if (spec) {
    fs.rmSync(dir, { recursive: true, force: true }); // clone needs an empty/absent dir
    const cloned = await cloneRepo(spec, dir);
    if (!cloned) { await report(job.id, false, 'git clone failed — check repo + token + branch', null); return; }
    fs.writeFileSync(path.join(dir, 'PROMPT.txt'), job.prompt);
    console.log(`[fixrunner] job ${job.id}: cloned ${spec.url.replace(/\/\/.*@/, '//***@')} @${spec.branch}`);
  }
  const { ok, result } = await runDevin(job.prompt, dir);
  const payload = readPayload(dir);
  console.log(`[fixrunner] job ${job.id} → ${ok ? 'done' : 'failed'}: ${result.slice(0, 160)}${payload ? ' [+payload]' : ''}`);
  const needsPayload = ['article', 'keywords', 'gp-article', 'manual-sub', 'variants'].includes(job.kind);
  await report(job.id, ok && (!needsPayload || !!payload), result, payload);
}

console.log(`[fixrunner] polling ${SERVER} every ${POLL_MS / 1000}s — Ctrl+C to stop`);
for (;;) {
  await tick().catch(e => console.error('[fixrunner] error:', e.message));
  await new Promise(r => setTimeout(r, POLL_MS));
}
