// scripts/build-blog-templates.mjs — renders web/blog/_template.html and
// web/blog/_index-template.html through the shared site shell, so articles
// published by the content autopilot (platform=static) look exactly like the
// rest of rankviper.com. Re-run after any shell.mjs design change.
// Placeholders preserved for server/contentengine.mjs publishStatic():
// article: {{title}} {{meta}} {{content}} {{schema}} {{date}} {{url}}
// index:   {{items}}
import fs from 'node:fs';
import path from 'node:path';
import { head, nav, footer } from './lib/shell.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');
const BLOG = path.join(ROOT, 'web', 'blog');
fs.mkdirSync(BLOG, { recursive: true });

/* ───────────── article template ───────────── */
// typography for the raw <p>/<h2>/<ul> HTML the writer produces, plus the
// conversion layout: wide container, article column + sticky CTA sidebar.
const articleCss = `
  .article-body{font-size:16.5px;line-height:1.75;color:#3a463f}
  .article-body p{margin:0 0 1.15em}
  .article-body h2{font-family:Fraunces,Georgia,serif;font-size:1.55rem;font-weight:600;letter-spacing:-.01em;color:#161d19;margin:1.9em 0 .65em;line-height:1.25}
  .article-body h3{font-family:Fraunces,Georgia,serif;font-size:1.2rem;font-weight:600;color:#161d19;margin:1.5em 0 .5em;line-height:1.3}
  .article-body ul,.article-body ol{margin:0 0 1.15em 1.3em;padding:0}
  .article-body li{margin-bottom:.45em}
  .article-body ul li{list-style:disc}
  .article-body ol li{list-style:decimal}
  .article-body a{color:#0e4f38;font-weight:500;text-decoration:underline;text-underline-offset:2px}
  .article-body a:hover{color:#136545}
  .article-body strong{color:#161d19;font-weight:600}
  .article-body blockquote{border-left:3px solid #a8d4bd;padding:.4em 0 .4em 1.1em;margin:1.3em 0;color:#3a463f;font-style:italic}
  .crumb{font-size:12.5px;color:#98a29a;font-weight:500}
  .crumb a{color:#67726a;text-decoration:none}
  .crumb a:hover{color:#0e4f38}
  .side-card{background:#fffefb;border:1px solid #e8e2d5;border-radius:1rem;padding:1.4rem}
  .post-card{display:block;background:#fffefb;border:1px solid #e8e2d5;border-radius:1rem;padding:1.5rem 1.6rem;transition:transform .3s cubic-bezier(.2,.7,.3,1),box-shadow .3s,border-color .3s;text-decoration:none}
  .post-card:hover{transform:translateY(-2px);box-shadow:0 16px 40px -16px rgba(14,79,56,.16);border-color:#a8d4bd}
  .post-title{display:block;font-family:Fraunces,Georgia,serif;font-size:1.25rem;font-weight:600;color:#161d19;line-height:1.3;letter-spacing:-.01em}
  .post-meta{display:block;margin-top:.55rem;font-size:14px;line-height:1.6;color:#67726a}
  .post-date{display:block;margin-top:.8rem;font-size:11.5px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#98a29a}
`;

const sidebar = `
    <aside class="lg:sticky lg:top-24 space-y-5 self-start">
      <div class="side-card !border-pine-200" style="background:#f0f7f2">
        <div class="label">Free scan</div>
        <p class="mt-3 text-[15px] font-medium text-ink-900 leading-snug">Is your site visible to Google — and to ChatGPT?</p>
        <p class="mt-2 text-[13.5px] leading-relaxed" style="color:var(--mut)">47 on-page checks plus an AI-citation probe. Free, one minute, no email wall.</p>
        <a href="/visibility/" class="btn px-6 py-3 text-sm mt-4 w-full text-center block">Run my free scan</a>
      </div>
      <div class="side-card">
        <div class="label">Never write again</div>
        <p class="mt-3 text-[14px] leading-relaxed" style="color:var(--mut)">Content Autopilot researches, writes and publishes answer-first articles like this one to your site on a schedule — engineered to rank and to be quoted by AI assistants.</p>
        <a href="/content-autopilot/" class="btn-ghost px-6 py-2.5 text-sm mt-4 w-full text-center block">See how it works</a>
      </div>
      <div class="side-card">
        <div class="label">Free tools</div>
        <div class="mt-3 space-y-2 text-[13.5px] font-medium">
          <a href="/tools/kw-cluster/" class="block hover:underline" style="color:#0e4f38">Keyword clustering →</a>
          <a href="/tools/content-brief/" class="block hover:underline" style="color:#0e4f38">Content brief generator →</a>
          <a href="/tools/meta-check/" class="block hover:underline" style="color:#0e4f38">Meta tag checker →</a>
          <a href="/tools/" class="block font-bold hover:underline" style="color:#0e4f38">All 24 free tools →</a>
        </div>
      </div>
    </aside>`;

const endCta = `
  <div class="card p-8 text-center !border-pine-200 mt-14" style="background:#f0f7f2">
    <h2 class="text-2xl tracking-tight leading-[1.15]">Want articles like this working for <em class="text-pine-600">your</em> site?</h2>
    <p class="mt-2.5 text-ink-500 text-sm max-w-md mx-auto">This piece was researched, written and published by RankViper's own content autopilot — the exact system we run for customers. Proof, not promises.</p>
    <a class="btn px-7 py-3 text-sm mt-5" href="/content-autopilot/">Put content on autopilot</a>
  </div>`;

const articleBody = `
  <div class="max-w-6xl mx-auto px-5 pt-10 pb-20">
    <div class="crumb"><a href="/">Home</a> &nbsp;/&nbsp; <a href="/blog/">Blog</a> &nbsp;/&nbsp; <span>{{title}}</span></div>
    <div class="mt-8 grid lg:grid-cols-[minmax(0,1fr)_300px] gap-12 items-start">
      <div class="min-w-0">
        <h1 class="text-3xl md:text-[40px] font-medium tracking-tight leading-[1.12]">{{title}}</h1>
        <div class="mt-3 text-[13px] font-medium" style="color:#98a29a">{{date}} · RankViper editorial</div>
        <div class="article-body mt-8">{{content}}</div>
        <div class="mt-10 text-[13px]" style="color:#98a29a"><a href="/blog/" class="hover:underline" style="color:#0e4f38">← Back to all articles</a></div>
        ${endCta}
      </div>
      ${sidebar}
    </div>
  </div>`;

const articleHtml = head({
  title: '{{title}} | RankViper',
  desc: '{{meta}}',
  canonical: '{{url}}',
  extraCss: articleCss,
  extraHead: '{{schema}}',
}) + '\n' + nav() + '\n' + articleBody + '\n' + footer();

fs.writeFileSync(path.join(BLOG, '_template.html'), articleHtml);
console.log('built web/blog/_template.html');

/* ───────────── blog index template ───────────── */
const indexBody = `
  <div class="max-w-6xl mx-auto px-5 pt-20 pb-10 text-center">
    <div class="max-w-3xl mx-auto">
      <div class="label" style="justify-content:center">The RankViper blog</div>
      <h1 class="mt-4 text-3xl md:text-[44px] font-medium tracking-tight leading-[1.08]">SEO that survives<br><em class="text-pine-600">the AI shift.</em></h1>
      <p class="mt-4 text-ink-500 text-[16.5px] leading-relaxed max-w-xl mx-auto">Answer-first guides on rankings, AI citations, directory links and visibility — the same playbook we run for customers, published in the open.</p>
    </div>
  </div>
  <div class="max-w-3xl mx-auto px-5 pb-20">
    <div class="space-y-4">{{items}}</div>
    <div class="card p-8 text-center !border-pine-200 mt-14" style="background:#f0f7f2">
      <h2 class="text-2xl tracking-tight leading-[1.15]">Articles like these, written for your site — automatically</h2>
      <p class="mt-2.5 text-ink-500 text-sm max-w-md mx-auto">Every post here was produced by our own content autopilot. The same pipeline can run on your blog, on your schedule.</p>
      <a class="btn px-7 py-3 text-sm mt-5" href="/content-autopilot/">See content autopilot</a>
    </div>
  </div>`;

const indexHtml = head({
  title: 'Blog — SEO & AI Visibility Guides | RankViper',
  desc: 'Answer-first guides on SEO, AI citations, directory links and online visibility — the exact playbook RankViper runs for customers, published in the open.',
  canonical: 'https://rankviper.com/blog/',
  extraCss: articleCss,
}) + '\n' + nav() + '\n' + indexBody + '\n' + footer();

fs.writeFileSync(path.join(BLOG, '_index-template.html'), indexHtml);
console.log('built web/blog/_index-template.html');

// seed an initial (empty) blog index so /blog/ resolves before the first article
const idxLive = path.join(BLOG, 'index.html');
if (!fs.existsSync(idxLive)) {
  fs.writeFileSync(idxLive, indexHtml.split('{{items}}').join('<p class="text-center text-ink-500 text-sm" style="padding:2rem 0">First articles are in production — check back within days.</p>'));
  console.log('seeded web/blog/index.html');
}
