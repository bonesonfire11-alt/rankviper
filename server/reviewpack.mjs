// server/reviewpack.mjs — "review us" link pack for the customer to send real
// customers. Legitimate review requests — never fake reviews.
export function reviewLinks(domain, name) {
  const d = domain.replace(/^www\./, '');
  return [
    { platform: 'Trustpilot', url: `https://www.trustpilot.com/evaluate/${d}`, note: 'claim profile first, then share this link' },
    { platform: 'Google Business', url: 'https://business.google.com/', note: 'get your review shortlink from GBP → Ask for reviews' },
    { platform: 'G2', url: `https://www.g2.com/products/${d}/reviews`, note: 'software products — claim profile first' },
    { platform: 'Capterra', url: 'https://www.capterra.com/vendors/sign-up', note: 'claim vendor profile, then use their review-link tool' },
    { platform: 'Yelp', url: `https://www.yelp.com/biz_claim`, note: 'claim your Yelp page, review link is on it' },
    { platform: 'Facebook Page', url: `https://facebook.com/pg/${name.toLowerCase().replace(/[^a-z0-9]+/g, '')}/reviews`, note: 'if you have a FB page' },
    { platform: 'BBB', url: 'https://www.bbb.org/customer-reviews', note: 'after BBB accreditation/claim' },
    { platform: 'Sitejabber', url: `https://www.sitejabber.com/online-business-registration`, note: 'register business → review link' },
  ];
}

export function reviewEmailTemplate(name, domain) {
  return `Subject: Quick favor — could you leave us a review?

Hi {customer_name},

Thanks for choosing ${name}! If you had a good experience, a 60-second honest review helps us more than any ad:

${reviewLinks(domain, name).slice(0, 3).map(l => `· ${l.platform}: ${l.url}`).join('\n')}

If anything went wrong, reply to this email first — we'd rather fix it.

${name} team
${domain}`;
}
