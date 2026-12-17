// src/pitch.mjs — guest-post / outreach pitch generator.
// node cli.mjs pitch --site <id> [--only name]
import { loadJSON } from './state.mjs';

export function loadTargets() {
  return loadJSON('data/outreach-targets.json', []);
}

export function buildPitch(kit, target) {
  const n = kit.name;
  const url = kit.contact?.website || kit.url;
  const topics = (kit.categories || []).slice(0, 3).join(', ');
  const topicLine = topics ? `around ${topics}` : 'in our space';
  if (target.type === 'guest-post') {
    return `Subject: Guest post pitch — 3 original article ideas for ${target.name}

Hi ${target.name} team,

I run ${n} (${url}) and I'd love to contribute an original, non-promotional article to ${target.name}.

Three ideas that fit your audience:
  1. "What we learned getting ${n} listed in 100+ directories" — real numbers, what moved the needle and what was wasted effort
  2. A practical guide ${topicLine} — actionable, not a pitch for our product
  3. "The honest state of directory/AI-citation marketing in ${new Date().getFullYear()}" — data from our own experiments

All original, 800+ words, written for your readers first. Happy to follow your contributor guidelines (${target.guidelines}).

Best,
${n} team
${url}`;
  }
  if (target.type === 'haro') {
    return `${target.name}: sign up for Connectively / Qwoted / Featured.
Set alerts for queries ${topics ? `about ${topics}` : 'in your niche'}.
Reply fast (same day), lead with a specific data point or anecdote, keep it under 200 words.`;
  }
  return `${target.name} (${target.type}): ${target.guidelines}
Angle for ${n}: lead with the story (${kit.tagline || n}), link only where it adds value.`;
}
