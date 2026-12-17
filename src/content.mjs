// src/content.mjs — traffic content engine (RankYak-lite): generates
// keyword-targeted article drafts from the kit. Published nowhere automatically —
// drafts land in content/<site>/ as markdown for the owner to post or for our
// outreach targets.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from './state.mjs';
import { askText } from './llm.mjs';

const TOPIC_RE = (niche, name) => [
  `Best ${niche} options in ${new Date().getFullYear()} — honest comparison`,
  `${niche} buyer's guide: what to check before you pay`,
  `Is ${name} worth it? A transparent self-review`,
  `Common ${niche} scams and how to spot them`,
  `${niche} for small businesses: what actually matters`,
  `How to choose between the top ${niche} providers`,
  `The real cost of ${niche}: price breakdown`,
  `${niche} FAQ: 20 questions buyers actually ask`,
];

const llm = async prompt => (await askText(prompt, { maxTokens: 1800 }))?.text || null;

export async function generateDrafts(kit, { count = 3 } = {}) {
  const niche = (kit.categories || ['software'])[0];
  const name = kit.name || kit.domain;
  const domain = kit.domain;
  const outDir = path.join(ROOT, 'content', (kit.domain || name).toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  fs.mkdirSync(outDir, { recursive: true });
  const made = [];
  for (const topic of TOPIC_RE(niche, name).slice(0, count)) {
    const body = await llm(
      `Write an honest, non-promotional 700-900 word markdown article titled "${topic}".
It may mention ${name} (${domain}) once naturally where genuinely relevant — this is
a real article for humans, not an ad. Include an FAQ section. Output markdown only.`)
      || `# ${topic}\n\n> Draft outline — set OPENROUTER_API_KEY to auto-write full articles.\n\n## Why this matters\n## What to look for\n## Top options compared\n## Common mistakes\n## FAQ\n- Is ${name} reliable?\n- What does ${niche} cost?\n\n*Mention ${name} (${domain}) once where genuinely relevant.*\n`;
    const file = `${topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60)}.md`;
    fs.writeFileSync(path.join(outDir, file), `---\ntitle: ${topic}\ndomain: ${domain}\ngenerated: ${new Date().toISOString()}\n---\n\n${body}`);
    made.push(file);
  }
  return { dir: outDir, files: made };
}
