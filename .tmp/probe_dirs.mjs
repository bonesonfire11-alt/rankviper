// Probe candidate directory domains: reachable + has a submit-like link.
const SUB = [/submit( your)? ?(site|url|link|website|business|listing|company|tool|product|startup|app)/i,
 /add (your|a) ?(site|url|link|website|business|listing|company|tool|product|startup)/i,
 /list your|get listed|claim (your|this)? ?(listing|profile|business)/i,
 /add url|suggest (a)? ?(site|tool|product)/i,
 /submit/i, /sign ?up|register|join/i];
const fs = await import('node:fs');
const domains = fs.readFileSync('.tmp/cand_urls.txt','utf8').split('\n').map(s=>s.trim()).filter(Boolean);
const existing = new Set(fs.readFileSync('.tmp/existing_dirs.txt','utf8').split('\n').map(s=>s.trim()));
const out = [];
for (const d of domains) {
  if (existing.has(d)) continue;
  try {
    const res = await fetch(`https://${d}/`, { headers:{'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36'}, redirect:'follow', signal: AbortSignal.timeout(9000) });
    if (!res.ok) { console.log(`SKIP ${d} http ${res.status}`); continue; }
    const html = await res.text();
    const links = [...html.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map(m=>({h:m[1],t:m[2].replace(/<[^>]+>/g,' ').trim()}));
    const hit = links.find(l => SUB.slice(0,6).some(p=>p.test(`${l.t} ${l.h}`))) || links.find(l=>SUB[6].test(`${l.t} ${l.h}`));
    out.push({ domain:d, status:res.status, submitLink: hit? hit.h : null });
    console.log(`${hit?'HIT ':'ok  '} ${d} ${hit?('→ '+hit.h.slice(0,80)):''}`);
  } catch(e) { console.log(`ERR  ${d} ${String(e.message||e).slice(0,60)}`); }
  await new Promise(r=>setTimeout(r,400));
}
fs.writeFileSync('.tmp/probe_results.json', JSON.stringify(out,null,1));
console.log('probed ok:', out.length);
