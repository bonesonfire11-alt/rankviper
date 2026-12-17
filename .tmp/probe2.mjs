const fs = await import('node:fs');
const domains = fs.readFileSync('.tmp/ai_candidates.txt','utf8').split('\n').map(s=>s.trim()).filter(Boolean);
const out = [];
let i=0;
for (const d of domains) {
  i++;
  try {
    const res = await fetch(`https://${d}/`, { headers:{'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36'}, redirect:'follow', signal: AbortSignal.timeout(8000) });
    const html = res.ok ? await res.text() : '';
    const hasSubmit = /submit|list-your|add-your|add-listing|get-listed|join/i.test(html);
    out.push({domain:d, status:res.status, hasSubmit});
    console.log(`${i}/${domains.length} ${res.ok?'ok  ':'skip'} ${d} ${hasSubmit?'submit+':''}`);
  } catch(e) { out.push({domain:d,status:0}); console.log(`${i}/${domains.length} ERR  ${d}`); }
  await new Promise(r=>setTimeout(r,350));
}
fs.writeFileSync('.tmp/ai_probe.json', JSON.stringify(out,null,1));
console.log('DONE reachable:', out.filter(x=>x.status).length, 'with submit:', out.filter(x=>x.hasSubmit).length);
