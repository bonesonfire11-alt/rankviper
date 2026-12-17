// Rebuild verified-directories.json = directories.json entries whose probe is ok*
import fs from 'node:fs';
const dirs = JSON.parse(fs.readFileSync('directories.json','utf8')).filter(d=>d.domain);
const results = JSON.parse(fs.readFileSync('probe-results.json','utf8'));
const out = [];
for (const d of dirs) {
  const r = results[d.name];
  if (!r?.status?.startsWith('ok')) continue;
  out.push({
    name: d.name, domain: r.domain || d.domain, category: d.category, tier: d.tier,
    segments: d.segments, countries: d.countries,
    submitUrl: r.submitUrl,
    requires: {
      account: !!r.hasPassword, captcha: !!r.signals?.captcha,
      googleSignin: !!r.signals?.googleSignin, paidTiers: !!r.signals?.paidTiers,
    },
    fields: r.fieldCount || 0,
  });
}
out.sort((a,b)=>(a.tier||9)-(b.tier||9)||a.name.localeCompare(b.name));
fs.writeFileSync('verified-directories.json', JSON.stringify(out,null,1)+'\n');
console.log('verified:',out.length);
