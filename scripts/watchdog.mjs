// scripts/watchdog.mjs — keeps the RankViper services + cloudflared tunnel
// alive on this PC. Runs via the RankViper-Watchdog scheduled task every
// 10 min. Restarts any missing process with the same start-services.bat
// pattern (minimized, logging). A dead tunnel = dark site even when every
// node service is healthy, so it's watched like a service and also probed
// externally: localhost up + rankviper.com down = wedged tunnel.
import { execSync, execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG = path.join(ROOT, 'watchdog.log');
const CLOUDFLARED = 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';
const SERVICES = [
  { match: 'server/api.mjs',        proc: 'node.exe',        start: 'server\\api.mjs',      log: 'api.log',      title: 'rv-api' },
  { match: 'server/worker.mjs',     proc: 'node.exe',        start: 'server\\worker.mjs',   log: 'worker.log',   title: 'rv-worker' },
  { match: 'tools/fixrunner.mjs',   proc: 'node.exe',        start: 'tools\\fixrunner.mjs', log: 'fixrunner.log', title: 'rv-fixrunner' },
  { match: 'tunnel run rankviper',  proc: 'cloudflared.exe', cmd: `"${CLOUDFLARED}" tunnel run rankviper`, log: 'tunnel.log', title: 'rv-tunnel' },
];

const stamp = () => new Date().toISOString();
const log = m => { const line = `[${stamp()}] ${m}\n`; process.stdout.write(line); try { appendFileSync(LOG, line); } catch {} };

let rows = '';
try {
  rows = execFileSync('powershell', ['-NoProfile', '-Command',
    `Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='cloudflared.exe'" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress`],
    { encoding: 'utf8', timeout: 30000 });
} catch (e) { log(`process query failed: ${e.message}`); process.exit(1); }
let procs = [];
try { const j = JSON.parse(rows || '[]'); procs = Array.isArray(j) ? j : [j]; } catch {}
const cmdlines = procs.map(p => String(p.CommandLine || '').replace(/\\/g, '/'));

let restarted = 0;
for (const s of SERVICES) {
  const alive = cmdlines.some(c => c.includes(s.match));
  if (alive) continue;
  log(`${s.match} not running — restarting`);
  try {
    const cmdline = s.cmd || `node ${s.start}`;
    execSync(`cmd /c start "${s.title}" /min cmd /c "${cmdline} >> ${s.log} 2>&1"`, { cwd: ROOT, timeout: 15000 });
    restarted++;
  } catch (e) { log(`restart failed for ${s.match}: ${e.message}`); }
}
// api liveness: process up but wedged counts as down too — probe the port
if (restarted === 0) {
  try {
    const r = await fetch('http://localhost:4321/', { signal: AbortSignal.timeout(8000) });
    if (!r.ok) log(`api alive but HTTP ${r.status}`);
  } catch {
    log('api process present but not answering on :4321 — restarting');
    try {
      for (const line of execSync('netstat -ano', { encoding: 'utf8' }).split('\n')) {
        if (/:4321\s+\S+\s+LISTENING\s+\d+/.test(line)) {
          const pid = line.trim().split(/\s+/).pop();
          execSync(`taskkill /PID ${pid} /F`, { timeout: 10000 });
        }
      }
    } catch {}
    try {
      execSync('cmd /c start "rv-api" /min cmd /c "node server\\api.mjs >> api.log 2>&1"', { cwd: ROOT, timeout: 15000 });
      restarted++;
    } catch (e) { log(`api restart failed: ${e.message}`); }
  }
}
// external probe: api healthy locally but rankviper.com unreachable = the
// tunnel itself is wedged (dns/edge/auth) even if cloudflared.exe is alive
if (restarted === 0) {
  try {
    const r = await fetch('https://rankviper.com/', { signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  } catch (e) {
    log(`external check failed (${e.message}) — restarting tunnel`);
    try {
      const pids = execSync('tasklist /fi "imagename eq cloudflared.exe" /fo csv /nh', { encoding: 'utf8' })
        .split('\n').map(l => l.match(/"cloudflared\.exe","(\d+)"/)?.[1]).filter(Boolean);
      for (const pid of pids) execSync(`taskkill /PID ${pid} /F`, { timeout: 10000 });
    } catch {}
    try {
      execSync(`cmd /c start "rv-tunnel" /min cmd /c ""${CLOUDFLARED}" tunnel run rankviper >> tunnel.log 2>&1"`, { cwd: ROOT, timeout: 15000 });
      restarted++;
    } catch (e2) { log(`tunnel restart failed: ${e2.message}`); }
  }
}
if (restarted) log(`restarted ${restarted} service(s)`);
else log('all services up');
