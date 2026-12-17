// src/variants.mjs — unique title/description copy per directory so every
// submission reads like a manual one, not a copy-paste blast.
// With an LLM key: real rewrite per directory (cached in submissions.variant).
// Without: deterministic spinner seeded by the directory name — still unique
// per dir, just templated.
import { askText, parseJSON, llmConfigured } from './llm.mjs';

const STARTERS = [
  '{name} helps customers find exactly what they need without the runaround.',
  'Looking for {niche}? {name} keeps it simple and straightforward.',
  '{name} is a {niche} service built for people who value their time.',
  'Founded to serve {geo} customers, {name} focuses on {niche} done right.',
  '{name} — a practical {niche} option worth a look.',
  'At {name}, the focus is {niche} with honest pricing and quick support.',
];
const CLOSERS = [
  'Free to browse, easy to reach.',
  'Support answers fast — usually same day.',
  'Thousands of customers served and counting.',
  'Transparent pricing, no hidden fees.',
  'Rated highly by real customers.',
  'Get started in minutes on the website.',
];
const MID = [
  'The team behind {name} built it after seeing how confusing {niche} options can be.',
  'What sets {name} apart is attention to detail and real human support.',
  '{name} keeps the offering focused: fewer gimmicks, more value.',
  'Customers pick {name} for reliability and plain-language answers.',
];
const TITLES = [
  '{name}', '{name} — {niche}', '{name} | {niche} services', '{name} ({domain})',
  '{name} - {niche} made simple', '{name} · {domain}', '{name}: {niche} for everyone',
  '{name} — trusted {niche}', '{name} | official site', '{name} — {geo}{niche}',
];

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
const pick = (arr, h, salt = 0) => arr[(h + salt) % arr.length];
const nicheOf = kit => (kit.categories?.[0] || kit.category?.primary || kit.segments?.[0] || 'service').replace(/_/g, ' ');
const fill = (t, kit) => t
  .replaceAll('{name}', kit.name)
  .replaceAll('{domain}', kit.domain || '')
  .replaceAll('{niche}', nicheOf(kit))
  .replaceAll('{geo}', kit.contact?.country ? kit.contact.country.toUpperCase() + ' ' : '');

// Deterministic unique copy for one directory. Same dir name → same variant
// (stable across re-runs), different dir name → different variant.
export function spunVariant(kit, dirName) {
  const h = hash(`${dirName}|${kit.domain || kit.name}`);
  const short = fill(pick(STARTERS, h), kit);
  const medium = `${short} ${fill(pick(MID, h, 3), kit)}`.slice(0, 250);
  const long = `${medium} ${fill(pick(CLOSERS, h, 7), kit)}`.slice(0, 500);
  return {
    title: fill(pick(TITLES, h, 11), kit).slice(0, 70),
    tagline: fill(pick(STARTERS, h, 5), kit).slice(0, 80),
    descriptionShort: short.slice(0, 120),
    descriptionMedium: medium,
    descriptionLong: long,
    spun: true,
  };
}

// LLM rewrite — one call per directory, returns same shape. Falls back to the
// spinner on any failure or unconfigured key.
export async function llmVariant(kit, dirName) {
  const base = spunVariant(kit, dirName);
  if (!llmConfigured()) return base;
  const src = kit.descriptions || { short: kit.descriptionShort, medium: kit.descriptionMedium };
  const prompt = `You write business directory listings. Rewrite the listing copy for "${kit.name}" so it is UNIQUE to the directory "${dirName}" — different phrasing, structure, and tone from any other directory. Rules:
- No URLs, no email addresses, no phone numbers in descriptions.
- Factual, plain English, no hype words like "best" or "#1" unless quoted.
- Respect lengths: short ≤120 chars, medium ≤250, long ≤500, tagline ≤80.
Business facts:
- name: ${kit.name}
- category: ${(kit.categories || []).join(', ')}
- source short: ${src.short || kit.tagline || ''}
- source medium: ${src.medium || ''}
Return ONLY JSON: {"title":"...","tagline":"...","short":"...","medium":"...","long":"..."}`;
  const r = await askText(prompt, { maxTokens: 600 }).catch(() => null);
  const j = parseJSON(r?.text);
  if (!j?.short && !j?.medium) return base;
  return {
    title: (j.title || base.title).slice(0, 70),
    tagline: (j.tagline || base.tagline).slice(0, 80),
    descriptionShort: (j.short || base.descriptionShort).slice(0, 120),
    descriptionMedium: (j.medium || base.descriptionMedium).slice(0, 250),
    descriptionLong: (j.long || base.descriptionLong).slice(0, 500),
    llm: r.provider,
  };
}

// Apply a variant onto a kit copy (kit itself is immutable — directories get
// their own view). Kit fields the variant doesn't cover pass through.
export function kitWithVariant(kit, v) {
  return {
    ...kit,
    name: kit.name, // business name stays canonical — variant affects listing title field only
    tagline: v.tagline || kit.tagline,
    descriptionShort: v.descriptionShort,
    descriptionMedium: v.descriptionMedium,
    descriptionLong: v.descriptionLong,
    listingTitle: v.title,
    variant: v,
  };
}
