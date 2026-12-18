// server/visibility.mjs — AI Visibility Score: is this brand findable/citable by AI search?
// Probes: AI-crawler access, llms.txt, schema/entity markup, Wikidata presence,
// and a live AI answer probe (does a search-enabled LLM know/cite this domain?).
import { fetchPage, normUrl, robotsTest } from './tools.mjs';
import { probeAll, engineVerdict } from './aiprobes.mjs';

const strip = html => html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

async function openAiSearchProbe(query) {
  // OpenAI Responses API with live web search — returns answer text + real citations
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  try {
    const r = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: process.env.OPENAI_SEARCH_MODEL || 'gpt-4.1',
        tools: [{ type: 'web_search' }],
        input: query,
      }),
      signal: AbortSignal.timeout(45000),
    });
    const j = await r.json();
    if (j.error || j.status !== 'completed') return null;
    const contents = (j.output || []).filter(o => o.type === 'message').flatMap(o => o.content || []);
    const answer = contents.filter(c => c.type === 'output_text').map(c => c.text).join('\n');
    const citations = contents.flatMap(c => c.annotations || []).filter(a => a.type === 'url_citation').map(a => a.url).filter(Boolean);
    return { answer, citations: [...new Set(citations)] };
  } catch { return null; }
}

export async function visibilityScore({ url }) {
  const u = normUrl(url);
  if (!u) throw new Error('valid domain or url required');
  const host = new URL(u).hostname.replace(/^www\./, '');
  const brand = host.split('.')[0];
  const checks = [];

  // 1. homepage fetch + basic indexability
  let html = '', status = 0;
  try { ({ text: html, status } = await fetchPage(u)); } catch (e) {
    return { url: u, score: 0, grade: 'unreachable', checks: [{ name: 'website reachable', pass: false, detail: e.message, fix: 'your site must load for any of this to matter' }] };
  }
  const noindex = /<meta[^>]+name=["']robots["'][^>]+content=["'][^"']*noindex/i.test(html);
  checks.push({
    name: 'site reachable & indexable', pass: status < 400 && !noindex, weight: 10,
    detail: noindex ? 'page has a noindex meta tag — invisible to search AND AI' : `HTTP ${status}`,
    fix: 'remove noindex / fix server errors',
  });

  // 2. AI crawler access (robots.txt)
  const AI_BOTS = ['oai-searchbot', 'gptbot', 'perplexitybot', 'claudebot', 'google-extended'];
  try {
    const rb = await robotsTest({ url: u });
    const blocked = rb.exists ? AI_BOTS.filter(b => rb.bots?.[b] && !rb.bots[b].allowed) : [];
    const fullyBlocked = rb.exists && blocked.length >= 4;
    checks.push({
      name: 'AI crawlers allowed', pass: !fullyBlocked, weight: 15,
      detail: !rb.exists ? 'no robots.txt — all crawlers welcome' : blocked.length ? `blocking: ${blocked.join(', ')}` : 'all AI crawlers allowed',
      fix: 'AI engines cannot cite what they cannot read — allow OAI-SearchBot, PerplexityBot, ClaudeBot in robots.txt',
    });
  } catch { checks.push({ name: 'AI crawlers allowed', pass: null, weight: 0, detail: 'robots.txt check failed' }); }

  // 3. llms.txt
  let llms = false;
  try { const r = await fetchPage(new URL(u).origin + '/llms.txt'); llms = r.status === 200 && r.text.length > 40; } catch { /* absent */ }
  checks.push({
    name: 'llms.txt present', pass: llms, weight: 8,
    detail: llms ? 'found — AI assistants get a guided tour of the site' : 'missing',
    fix: 'generate one free with our llms.txt tool and upload it to your domain root',
  });

  // 4. entity/schema markup
  const hasSchema = /application\/ld\+json/.test(html);
  const hasOrg = /"@type"\s*:\s*"Organization"|"@type"\s*:\s*\[?[^\]]*"Organization"/i.test(html) || /LocalBusiness/i.test(html);
  checks.push({
    name: 'organization schema markup', pass: hasOrg, weight: 12,
    detail: hasOrg ? 'Organization/LocalBusiness schema found — machines can understand the brand entity' : hasSchema ? 'schema exists but no Organization/LocalBusiness type' : 'no JSON-LD schema at all',
    fix: 'add Organization schema with name, url, logo, sameAs — it is how machines learn who you are',
  });

  // 5. sameAs/social presence signals
  const socials = [...html.matchAll(/https?:\/\/(www\.)?(facebook\.com|twitter\.com|x\.com|linkedin\.com|instagram\.com|youtube\.com)\//gi)].length;
  checks.push({
    name: 'social profile links', pass: socials >= 2, weight: 5,
    detail: socials ? `${socials} social profile links found` : 'no social profiles linked from the site',
    fix: 'link your social profiles — corroborating sources build the brand entity AI trusts',
  });

  // 6. Wikidata / Wikipedia entity
  let wiki = null;
  try {
    const wd = await fetch(`https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(brand)}&language=en&format=json&limit=3`, { signal: AbortSignal.timeout(10000) }).then(r => r.json());
    const hit = (wd.search || []).find(e => (e.label || '').toLowerCase() === brand.toLowerCase() || (e.match?.text || '').toLowerCase().includes(host));
    wiki = hit ? `found: "${hit.label}" (${hit.id})` : null;
  } catch { /* optional */ }
  checks.push({
    name: 'Wikidata knowledge-graph entity', pass: !!wiki, weight: 10,
    detail: wiki || 'no Wikidata entry — AI engines use it as a ground-truth source',
    fix: 'a Wikidata entry anchors your brand in the knowledge graph every AI reads',
  });

  // 7. live multi-engine probe — what do ChatGPT, Gemini and Perplexity ACTUALLY
  // answer about this brand today, with live web retrieval on each engine?
  const engines = await probeAll(`What is ${host}? What does this company or website do?`);
  const verdicts = {};
  for (const [eng, res] of Object.entries(engines)) verdicts[eng] = engineVerdict(res, host, brand);
  const probed = Object.values(verdicts).filter(v => v.probed);
  if (probed.length) {
    const citedCount = probed.filter(v => v.cited).length;
    const namedCount = probed.filter(v => v.named).length;
    const perEngine = Object.entries(verdicts).map(([eng, v]) =>
      `${eng}: ${!v.probed ? 'unavailable' : v.cited ? 'cites you directly' : v.named ? 'knows you, cites others' : 'no information'}`).join(' · ');
    checks.push({
      name: 'AI engines know & cite the brand (live probe)', pass: citedCount >= 2 ? true : namedCount >= 1 ? 'partial' : false, weight: 25,
      detail: perEngine,
      engines: verdicts,
      citations: [...new Set(probed.flatMap(v => v.citations || []))].slice(0, 8),
      fix: citedCount ? null : 'publish answer-first content, get listed where AI looks for references, and build citation coverage',
    });
  } else {
    checks.push({ name: 'AI engines know & cite the brand (live probe)', pass: null, weight: 0, detail: 'live probe unavailable right now' });
  }

  // 8. content substance — thin sites have nothing to cite
  const words = strip(html).split(' ').filter(Boolean).length;
  checks.push({
    name: 'content substance on homepage', pass: words >= 200, weight: 5,
    detail: `~${words} words on the homepage`,
    fix: 'thin pages give AI nothing to quote — answer the questions your buyers actually ask',
  });

  // score = weighted pass rate
  const totalW = checks.reduce((n, c) => n + (c.weight || 0), 0);
  const got = checks.reduce((n, c) => n + (c.pass === true ? c.weight : c.pass === 'partial' ? c.weight * 0.5 : 0), 0);
  const score = totalW ? Math.round((got / totalW) * 100) : 0;
  const grade = score >= 75 ? 'strong — AI engines can find and cite you' : score >= 45 ? 'partially visible — big gaps to close' : 'nearly invisible to AI search';
  return { url: u, domain: host, brand, score, grade, checks, probedAt: new Date().toISOString() };
}
