// server/outreach.mjs — genuine backlink outreach pack.
// Two real tactics:
//  1. unlinked-mention reclamation: sites that mention the domain but don't
//     link to it → politely ask for the link (highest-converting white-hat).
//  2. resource/directory gap: high-authority directories the site is absent
//     from (already computed by the off-page audit) → submit/claim.
// Output is a pack of concrete targets + ready-to-send copy — the human
// sends the emails (we don't spam).

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36' };

// Check whether a page that mentions the domain already links to it.
async function pageLinksTo(url, domain) {
  try {
    const res = await fetch(url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(10000) });
    if (!res.ok) return { reachable: false, links: false };
    const html = await res.text();
    const re = new RegExp(`<a[^>]+href=["'][^"']*${domain.replace(/\./g, '\\.')}[^"']*["']`, 'i');
    return { reachable: true, links: re.test(html) };
  } catch { return { reachable: false, links: false }; }
}

// mentionCandidates: [{url, host}] from the off-page audit's mention samples.
export async function buildOutreachPack({ siteUrl, siteName, offpage }) {
  const domain = new URL(/^https?:\/\//i.test(siteUrl) ? siteUrl : `https://${siteUrl}`).hostname.replace(/^www\./, '');
  const mentions = (offpage?.mentions?.samples || []).slice(0, 15);

  const checked = await Promise.all(mentions.map(async m => {
    const r = await pageLinksTo(m.url, domain);
    return { host: m.host, url: m.url, ...r };
  }));

  const unlinked = checked.filter(c => c.reachable && !c.links);
  const linked = checked.filter(c => c.links);

  const targets = unlinked.map(c => ({
    site: c.host, mentionUrl: c.url, type: 'unlinked-mention',
    subject: `Quick fix on your ${siteName || domain} mention`,
    body:
`Hi — thanks for mentioning ${siteName || domain} on ${c.host}.

I noticed the mention (${c.url}) isn't linked — could you add the link so readers can click through? It's:

https://${domain}

Happy to return the favour. Thanks!`,
  }));

  // directory gap targets (from the off-page audit's missing list)
  const dirTargets = (offpage?.missingDirectories || []).map(name => ({
    site: name, type: 'missing-directory',
    subject: `Get ${siteName || domain} listed`,
    body: `Submit/claim the profile on ${name} — details are in your listing kit on the dashboard.`,
  }));

  return {
    domain,
    mentionsChecked: checked.length,
    unlinkedCount: unlinked.length,
    linkedCount: linked.length,
    unreachable: checked.filter(c => !c.reachable).length,
    targets: [...targets, ...dirTargets],
    generatedAt: new Date().toISOString(),
  };
}
