// scripts/build-legal.mjs — privacy / terms / refund / contact in the shared shell.
import fs from 'node:fs';
import path from 'node:path';
import { head, nav, footer } from './lib/shell.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');

const write = (route, html) => {
  const dir = path.join(ROOT, 'web', ...route.split('/').filter(Boolean));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), html);
  console.log('built /' + route.replace(/^\/|\/$/g, '') + '/');
};

const assemble = (opts, body) => head(opts) + '\n' + nav() + '\n' + body + '\n' + footer();

const legalHero = (h1, sub) => `
  <div class="max-w-6xl mx-auto px-5 pt-20 pb-10">
    <div class="max-w-3xl">
      <h1 class="text-3xl md:text-4xl font-medium tracking-tight leading-[1.1]">${h1}</h1>
      <p class="mt-3 text-ink-500 text-[15.5px] leading-relaxed">${sub}</p>
    </div>
  </div>`;

const legalBody = inner => `
  <section class="pb-20"><div class="max-w-6xl mx-auto px-5"><div class="max-w-3xl text-ink-500 text-[15px] leading-relaxed space-y-5">
  ${inner}</div></div></section>`;

const h3 = t => `<h3 class="font-display text-lg text-ink-900 pt-2">${t}</h3>`;
const updated = `<p class="text-xs text-ink-400">Last updated: December 2026</p>`;

/* ───────────── PRIVACY ───────────── */
write('privacy', assemble({
  title: 'Privacy Policy | RankViper',
  desc: 'What data RankViper collects, why, and what we never do with it.',
  canonical: 'https://rankviper.com/privacy/',
}, legalHero('Privacy policy', 'Plain-language version: we collect what the service needs, we never sell anything, and your dashboard data is yours alone.')
+ legalBody(`
  ${updated}
  ${h3('What we collect')}
  <p><b class="text-ink-900">Order information.</b> When you order, we store your email, website URL, and the business details needed for directory listings (business name, description, categories, and optionally phone, address, founding year, team size, and social profiles). This information exists specifically to fill directory forms accurately.</p>
  <p><b class="text-ink-900">Website content.</b> We crawl your public pages to run audits and build your listing kit — the same pages any visitor or search engine sees.</p>
  <p><b class="text-ink-900">Usage data.</b> Standard server logs (IP address, pages requested) for security and rate limiting. We do not run analytics trackers or advertising pixels on rankviper.com.</p>
  ${h3('How submissions use your data')}
  <p>Directory submissions inherently publish business details to third-party directories — that is the service you are buying. For signup verification we use our own generated email addresses wherever possible, so confirmation mail does not flood your inbox. Where a directory requires your real contact email publicly, we use the one you provided in your listing kit.</p>
  ${h3('What we never do')}
  <p>We never sell or rent your information. We never publish your customer status, your dashboard contents, or your proof artifacts publicly — your dashboard is private to its link. We never use your content engine credentials (WordPress passwords, webhooks) for anything other than publishing your articles.</p>
  ${h3('Payment data')}
  <p>Payments are processed by Stripe. We never see or store your card number — Stripe's hosted checkout handles it entirely.</p>
  ${h3('Retention & deletion')}
  <p>Order data is retained while your monitoring window is active so rechecks and reports work. Email us any time to delete your order data — listings already published on third-party directories are subject to those platforms' own policies, but we will help you request removal where platforms support it.</p>
  ${h3('Contact')}
  <p>Privacy questions: <a class="text-pine-700 font-semibold" href="/contact/">contact us</a>.</p>
`)));

/* ───────────── TERMS ───────────── */
write('terms', assemble({
  title: 'Terms of Service | RankViper',
  desc: 'The terms governing RankViper services — what we deliver, what we cannot guarantee, and the rules of use.',
  canonical: 'https://rankviper.com/terms/',
}, legalHero('Terms of service', 'The honest version: we deliver verifiable work, we cannot control third-party platforms, and we do not promise ranking outcomes nobody can promise.')
+ legalBody(`
  ${updated}
  ${h3('The service')}
  <p>RankViper provides on-page SEO audits, directory citation submissions, content creation and publishing, and AI visibility monitoring. What you receive is verifiable work product: submission proof, live listing links, published articles, audit findings, and monitoring reports.</p>
  ${h3('What we cannot control')}
  <p>Third-party directories, search engines, and AI platforms are independent operators. A directory may reject, delay, or later remove a listing; search engines rank pages by their own systems; AI engines choose their own sources. We guarantee the work — submissions made, content published, proof delivered — not specific ranking or citation outcomes, which no honest provider can guarantee.</p>
  ${h3('Your responsibilities')}
  <p>You confirm you own or are authorized to act for the website you submit. You provide accurate business information. You will not use the service for illegal content, deceptive practices, or to misrepresent your business on third-party platforms.</p>
  ${h3('Content autopilot')}
  <p>Articles are written by AI against live research and published to your connected site. You may run the autopilot in draft-review mode — nothing publishes without your approval. You remain the publisher of record for content on your site and may edit or remove anything at any time. Monthly subscriptions cancel any time and run to the end of the paid period.</p>
  ${h3('Acceptable use of free tools')}
  <p>Free tools are rate-limited per user and intended for manual use. Automated scraping of the tools themselves may be blocked.</p>
  ${h3('Liability')}
  <p>To the maximum extent permitted by law, liability is limited to the amount you paid for the service in question. We are not liable for indirect losses including lost rankings, traffic, or revenue.</p>
`)));

/* ───────────── REFUND ───────────── */
write('refund', assemble({
  title: 'Refund Policy | RankViper',
  desc: 'RankViper refunds: what qualifies, what does not, and how to request one.',
  canonical: 'https://rankviper.com/refund/',
}, legalHero('Refund policy', 'Simple version: if we did not do the work, you get your money back. If we did, you can see exactly what was done — with proof.')
+ legalBody(`
  ${updated}
  ${h3('One-time packages')}
  <p><b class="text-ink-900">Before work starts:</b> full refund, no questions — ask any time before your run begins.</p>
  <p><b class="text-ink-900">After work starts:</b> because every submission, fix, and artifact is documented on your dashboard with proof, refunds are proportional to work not yet done. If we fail to deliver the core service — for example a citation run that cannot complete the substantial majority of its matched directories — you are entitled to a proportional or full refund depending on severity.</p>
  ${h3('The verified-listings guarantee')}
  <p>Citation plans carry a published minimum of <b class="text-ink-900">verified live listings within 60 days</b> of your run finishing — Starter 15, Growth 40, High DA/PA 25, Go For Both 40, All-in-One 60. "Verified" means our own recheck found your link live on the directory, not just a submitted form — the same live/dropped statuses you see on your dashboard. If we land under the target, choose either: we keep submitting replacements at no charge until it's met, or a pro-rata refund of the shortfall. The guarantee meter is on your order dashboard the whole time — no email required to check it.</p>
  ${h3('Monthly subscriptions')}
  <p>Cancel any time — service continues to the end of the paid period, then stops. We do not refund partial months retroactively, but if the autopilot fails to deliver its articles in a given month through our fault, that month is refunded or credited, your choice.</p>
  ${h3('What is not refundable')}
  <p>Outcomes controlled by third parties: a directory rejecting or later removing a listing, search ranking positions, or whether AI engines choose to cite you. These are the honest limits of the industry — what we control is the work, and the work is always proven.</p>
  ${h3('How to request')}
  <p>Email us from your order email via the <a class="text-pine-700 font-semibold" href="/contact/">contact page</a> with your dashboard link or order email. Refunds are processed to the original payment method, typically within 5–10 business days depending on your bank.</p>
`)));

/* ───────────── CONTACT ───────────── */
write('contact', assemble({
  title: 'Contact Us | RankViper',
  desc: 'Reach the RankViper team — order support, questions about plans, or partnership inquiries.',
  canonical: 'https://rankviper.com/contact/',
}, `
  <div class="max-w-6xl mx-auto px-5 pt-20 pb-10 text-center">
    <div class="max-w-2xl mx-auto">
      <h1 class="text-3xl md:text-4xl font-medium tracking-tight leading-[1.1]">Talk to a human.</h1>
      <p class="mt-3 text-ink-500 text-[15.5px] leading-relaxed">Fastest for order questions: include your dashboard link or order email. We answer within one business day, usually much faster.</p>
    </div>
  </div>
  <section class="pb-20"><div class="max-w-6xl mx-auto px-5"><div class="max-w-4xl mx-auto">
    <div class="grid md:grid-cols-2 gap-5">
      <div class="card lift p-6">
        <h3 class="font-semibold text-lg">Order support</h3>
        <p class="mt-2 text-sm text-ink-500 leading-relaxed">Questions about an existing order, missing proof, or a listing issue. Include your dashboard link or the email you ordered with.</p>
        <a class="btn px-6 py-2.5 text-sm mt-4" href="mailto:support@rankviper.com?subject=Order%20support">support@rankviper.com</a>
      </div>
      <div class="card lift p-6">
        <h3 class="font-semibold text-lg">Before you buy</h3>
        <p class="mt-2 text-sm text-ink-500 leading-relaxed">Not sure which plan fits? The free scan answers most questions — it shows your audit score and exactly which directories match your site, before any payment.</p>
        <a class="btn-ghost px-6 py-2.5 text-sm mt-4" href="/">Run the free scan</a>
      </div>
      <div class="card lift p-6">
        <h3 class="font-semibold text-lg">Lost your dashboard?</h3>
        <p class="mt-2 text-sm text-ink-500 leading-relaxed">Your dashboard link is in your order email. If you lost it, use the recovery tool — we will resend your links.</p>
        <a class="btn-ghost px-6 py-2.5 text-sm mt-4" href="/account">Recover access</a>
      </div>
      <div class="card lift p-6">
        <h3 class="font-semibold text-lg">Agencies &amp; volume</h3>
        <p class="mt-2 text-sm text-ink-500 leading-relaxed">Reselling or running multiple client sites? The Volume plan is built for you — ask about bulk ordering.</p>
        <a class="btn-ghost px-6 py-2.5 text-sm mt-4" href="mailto:support@rankviper.com?subject=Agency%20inquiry">Ask about volume</a>
      </div>
    </div>
  </div></div></section>`));

console.log('legal pages done');
