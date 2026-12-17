// server/growthpack.mjs — deliverables beyond directory submissions:
//   launchkit → launch-day playbook for Product Hunt / BetaList / Microlaunch
//   ecopack   → ecosystem profile claim guides (Crunchbase, F6S, StackShare…)
// Both are ordered, step-by-step kits generated from the site's own kit data —
// real work products the customer executes, not filler.

const esc = s => String(s || '').replace(/</g, '&lt;');

// ---------- 1. Launch-platform kit ----------
// A spike of high-authority links + real users on one coordinated launch day.
export function launchKit(site) {
  const { name, url, tagline, kit } = site;
  const shortDesc = kit?.descriptions?.short || tagline || '';
  const cats = (kit?.categories || []).slice(0, 3);
  return {
    tagline: kit?.tagline || tagline || '',
    assets: [
      { asset: 'Logo (PNG, transparent, 240×240 + 1024×1024)', why: 'every platform asks first' },
      { asset: '5 screenshots (1200×675 or 1280×800)', why: 'PH gallery — first shot is the thumbnail' },
      { asset: '30-second demo video / GIF', why: 'PH + BetaList boost listing rank' },
      { asset: '60-char tagline', why: `"${shortDesc.slice(0, 57)}…" — yours is ready` },
      { asset: 'First-comment draft', why: 'makers comment first on PH — write it before launch' },
    ],
    platforms: [
      {
        name: 'Product Hunt', url: 'https://www.producthunt.com/posts/new',
        authority: 'DR 92', when: 'Tue–Thu, 12:01am PST launch slot',
        steps: [
          'Create your maker account 3+ days early — brand-new accounts get flagged',
          'Prepare: 240×240 logo, tagline, 4–5 gallery images, first-comment draft',
          'Schedule launch for Tuesday–Thursday 00:01 PST (fresh leaderboard cycle)',
          'Line up 10–20 real users to engage — PH ranks on comments, not just upvotes',
          'Post your first comment immediately: problem → what you built → ask for feedback',
          'Reply to EVERY comment within the hour — engagement velocity matters',
        ],
      },
      {
        name: 'BetaList', url: 'https://betalist.com/submit',
        authority: 'DR 74', when: 'submit 2–3 weeks before PH launch',
        steps: [
          'Submit with a clear "in beta / early access" angle',
          'Free listing takes ~30 days; paid fast-track ~72h',
          'Use it as a warm-up: collect emails, soft-test your tagline',
        ],
      },
      {
        name: 'Microlaunch', url: 'https://microlaunch.net/',
        authority: 'DR 60+', when: 'after PH — keeps the momentum loop alive',
        steps: [
          'Free weekly leaderboard — launch, collect votes for a week',
          'Dofollow link on the launch page stays permanently',
          'Good second-wave: smaller pool, easier to place top-3',
        ],
      },
      {
        name: 'Uneed / PeerPush / Indie Hackers launch threads',
        url: 'https://www.uneed.best/', authority: 'DR 50–70', when: 'launch week',
        steps: [
          'Same assets as PH — these platforms approve fast',
          'IH "I just launched" thread: tell the story, not a pitch',
        ],
      },
    ],
    timeline: [
      { day: 'D-14', action: `Submit BetaList + start assets. Claim Product Hunt maker account` },
      { day: 'D-7', action: 'Warm up: post on IH/Reddit communities in your niche (value, not links)' },
      { day: 'D-2', action: 'Line up 10–20 supporters for launch-day engagement' },
      { day: 'D-0', action: 'PH launch 00:01 PST → first comment → reply to everything all day' },
      { day: 'D+1', action: 'Microlaunch + Uneed submissions — ride the PH tail' },
      { day: 'D+7', action: 'Post-mortem thread on IH ("we launched on PH, here are the numbers")' },
    ],
    emailDraft: {
      subject: `${name} is launching on Product Hunt — would love your feedback`,
      body: `Hi {{name}},\n\nWe're launching ${name || 'our product'} on Product Hunt this week.\n${shortDesc}\n\nWould love 30 seconds of your honest feedback:\n${url}\n\n— the ${name || ''} team`,
    },
  };
}

// ---------- 2. Ecosystem profile pack ----------
// Claimable brand profiles — free accounts that carry a backlink + rich result.
export function ecoPack(site) {
  const { name, url, kit } = site;
  const domain = new URL(url).hostname;
  const cats = kit?.categories || [];
  return [
    {
      name: 'Crunchbase', da: 'DR 92', url: 'https://www.crunchbase.com/',
      type: 'company profile', effort: '15 min', link: 'dofollow',
      steps: [
        'Create a personal account → "Add new company"',
        `Fill: ${name || 'your company'} · website ${url} · founded date · location`,
        'Add a one-line description + logo — descriptions get indexed',
        'Crunchbase links are dofollow and age well — this is a top-5 free link',
      ],
    },
    {
      name: 'F6S', da: 'DR 80', url: 'https://www.f6s.com/',
      type: 'startup profile', effort: '20 min', link: 'dofollow',
      steps: [
        'Sign up → create company profile (free tier is enough)',
        'Complete every field — F6S ranks profiles by completeness',
        'Apply to 2–3 relevant open programs — each application is another indexed page',
      ],
    },
    {
      name: 'StackShare / Stacklist', da: 'DR 65', url: 'https://stackshare.io/',
      type: 'tool/tech profile', effort: '10 min', link: 'dofollow',
      steps: [
        'Add your product as a "tool" if it\'s software',
        'Create your personal stack listing the tool — double exposure',
      ],
    },
    {
      name: 'Wellfound (AngelList)', da: 'DR 90', url: 'https://wellfound.com/',
      type: 'startup/jobs profile', effort: '20 min', link: 'dofollow',
      steps: [
        'Create company profile → add website, tagline, markets',
        'Even one open role makes the profile "active" = indexed faster',
      ],
    },
    {
      name: 'Product Hunt maker/product page', da: 'DR 92', url: 'https://www.producthunt.com/',
      type: 'product profile', effort: '10 min', link: 'dofollow',
      steps: [
        'Even without a launch, add your product under "Products"',
        'Makers page links your site — permanent, dofollow',
      ],
    },
    {
      name: 'AlternativeTo / Slant', da: 'DR 78', url: 'https://alternativeto.net/',
      type: 'comparison listing', effort: '15 min', link: 'dofollow',
      steps: [
        `Add ${name || 'your product'} → suggest it as alternative to 3–5 known competitors`,
        `Your categories (${cats.slice(0, 2).join(', ') || 'your niche'}) = target competitor categories`,
      ],
    },
    {
      name: 'G2 / Capterra / GetApp', da: 'DR 90+', url: 'https://www.g2.com/',
      type: 'review platform', effort: '30 min + review gathering', link: 'varies (nofollow profile, dofollow category pages)',
      note: 'Only if you can collect real user reviews — empty G2 profiles hurt more than help.',
      steps: [
        'Claim the vendor listing → complete profile → install review widget',
        'Seed 5–10 reviews from real early users before driving any traffic to it',
      ],
    },
    {
      name: 'LinkedIn company page', da: 'DR 98', url: 'https://www.linkedin.com/company/setup/new/',
      type: 'social profile', effort: '10 min', link: 'nofollow (but feeds entity/brand signals)',
      steps: [
        'Create page → link website → post 1 update/month',
        'Not a backlink play — it\'s the "is this a real company" trust signal Google checks',
      ],
    },
  ];
}

// ---------- HTML renderer (shared page style with reviewpack) ----------
export function packPage({ title, intro, back, body }) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} — RankViper</title>
<style>body{font-family:Inter,system-ui;background:#faf8f3;color:#161d19;max-width:700px;margin:40px auto;padding:0 16px}h1{font-family:Georgia,serif;font-weight:500;font-size:26px}h2{font-family:Georgia,serif;font-size:19px;font-weight:500;margin:26px 0 4px}a{color:#0e4f38;font-weight:600}.card{background:#fffefb;border:1px solid #e8e2d5;border-radius:12px;padding:18px 20px;margin:12px 0}.card h3{margin:0 0 2px;font-size:15px}.muted{color:#67726a;font-size:13px}.pill{font-size:10.5px;padding:2px 8px;border-radius:999px;background:#edf5f0;color:#0e4f38;font-weight:700;margin-left:6px}ol{margin:8px 0 0;padding-left:20px}li{font-size:13.5px;margin:5px 0;color:#3a463f}.asset{font-size:13.5px;padding:6px 0;border-bottom:1px solid #f0ebdf}.tl{display:flex;gap:10px;font-size:13.5px;padding:5px 0}.tl b{color:#0e4f38;min-width:42px}pre{white-space:pre-wrap;background:#f7f4ec;border:1px solid #e8e2d5;border-radius:8px;padding:14px;font-size:13px}</style></head><body>
<h1>${esc(title)}</h1><p class="muted">${esc(intro)}</p>${body}
<p class="muted" style="margin-top:30px"><a href="${back}">← back to your dashboard</a></p></body></html>`;
}
