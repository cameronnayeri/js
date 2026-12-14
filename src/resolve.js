'use strict';
// Works out where a company posts its jobs: a job system with a public feed,
// a job system we can only link to, or a plain careers page to scan.
const http = require('./http');
const { norm, domainLabel, decodeEntities } = require('./util');

const FEEDS = [
  ['greenhouse', /(?:boards|job-boards)(\.eu)?\.greenhouse\.io\/(?:embed\/job_board(?:\/js)?\/?\?for=)?([a-z0-9_-]+)/i],
  ['greenhouse', /greenhouse\.io\/[^"'\s]*[?&]for=()([a-z0-9_-]+)/i],
  ['lever', /jobs\.(eu\.)?lever\.co\/([a-z0-9_.-]+)/i],
  ['ashby', /jobs\.ashbyhq\.com\/()([a-z0-9_.%-]+)/i],
  ['workable', /apply\.workable\.com\/()([a-z0-9_-]+)/i],
  ['recruitee', /https?:\/\/()([a-z0-9-]+)\.recruitee\.com/i],
  ['smartrecruiters', /(?:jobs|careers)\.smartrecruiters\.com\/()([a-z0-9_-]+)/i]
];
const BAD_TOKEN = /^(embed|api|v1|jobs?|js|careers|j|www|app|static|assets|cdn|internal|widget)$/i;
// Job systems with no open feed. We can tell you which one it is and link you there.
const LINK_ONLY = [
  ['Workday', /myworkdayjobs\.com|\.workday\.com/i], ['iCIMS', /icims\.com/i], ['Jobvite', /jobvite\.com/i], ['BambooHR', /bamboohr\.com/i],
  ['Paylocity', /paylocity\.com/i], ['ADP', /workforcenow\.adp\.com|recruiting\.adp\.com/i], ['UKG', /ultipro\.com|ukg\.com/i], ['Taleo', /taleo\.net/i],
  ['SuccessFactors', /successfactors\.com/i], ['Rippling', /ats\.rippling\.com/i], ['Gusto', /jobs\.gusto\.com/i], ['Teamtailor', /teamtailor\.com/i],
  ['Breezy', /breezy\.hr/i], ['JazzHR', /applytojob\.com/i], ['Paycom', /paycomonline\.net/i], ['Dayforce', /dayforcehcm\.com/i],
  ['Personio', /personio\.(com|de)/i], ['Pinpoint', /pinpointhq\.com/i], ['Wellfound', /wellfound\.com/i], ['LinkedIn', /linkedin\.com\/company\/[^"']+\/jobs/i]
];
const CAREER_LINK = /careers?|jobs?\b|join[- ]?(us|our|the)|work[- ]with[- ]us|we'?re hiring|hiring|opportunit|open[- ](roles|positions)|vacanc/i;
const PATHS = ['/careers', '/jobs', '/join', '/careers/', '/about/careers', '/join-us', '/work-with-us', '/company/careers'];

function detectFeed(html, finalUrl) {
  const hay = String(finalUrl || '') + '\n' + String(html || '');
  for (const [type, re] of FEEDS) {
    const m = hay.match(re);
    if (m && m[2] && !BAD_TOKEN.test(m[2])) return { type, token: decodeURIComponent(m[2]), eu: !!m[1] };
  }
  return null;
}
function detectLinkOnly(html, finalUrl) {
  const hay = String(finalUrl || '') + '\n' + String(html || '');
  for (const [name, re] of LINK_ONLY) if (re.test(hay)) return name;
  return null;
}
function careerLinks(html, baseUrl) {
  const out = [];
  const re = /<a\b[^>]*?href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const text = m[2].replace(/<[^>]+>/g, ' ').trim();
    if (!CAREER_LINK.test(text) && !CAREER_LINK.test(m[1])) continue;
    if (/^(mailto:|tel:|javascript:)/i.test(m[1])) continue;
    try { const u = new URL(decodeEntities(m[1]), baseUrl).href; if (!out.includes(u)) out.push(u); } catch (e) {}
  }
  // prefer the ones that say careers or jobs outright
  return out.sort((a, b) => (/career|job/i.test(b) ? 1 : 0) - (/career|job/i.test(a) ? 1 : 0)).slice(0, 3);
}

const VERSION = 2; // raise this to make every company get looked up again

async function resolveCompany(c) {
  const res = { v: VERSION, at: new Date().toISOString(), feed: null, linkOnly: null, careersUrl: c.careers || null, error: null };
  if (c.ats) { res.feed = c.ats; return res; }
  const pages = [];
  const tryPage = async url => {
    try { const r = await http.get(url, { retries: 0, timeout: 15000 }); pages.push({ url: r.url, html: r.body }); return pages[pages.length - 1]; }
    catch (e) { return null; }
  };
  let home = null;
  if (c.careers) await tryPage(c.careers);
  if (!pages.length || !detectFeed(pages[0].html, pages[0].url)) home = await tryPage(c.url);
  let hit = pages.map(p => detectFeed(p.html, p.url)).find(Boolean);
  if (!hit && home) {
    let links = careerLinks(home.html, home.url);
    if (!links.length && !c.careers) {
      for (const p of PATHS) { // no careers link on the homepage: try the usual addresses
        let u; try { u = new URL(p, home.url).href; } catch (e) { continue; }
        const pg = await tryPage(u);
        if (pg && /career|job|join|hiring|position|opening/i.test(pg.html.slice(0, 200000))) { links = []; res.careersUrl = pg.url; break; }
        if (pg) pages.pop();
      }
    }
    for (const u of links) {
      if (pages.some(p => p.url === u)) continue;
      const pg = await tryPage(u);
      if (pg && !res.careersUrl) res.careersUrl = pg.url;
      if (pg && (hit = detectFeed(pg.html, pg.url))) break;
    }
  }
  if (!res.careersUrl && c.careers && pages[0]) res.careersUrl = pages[0].url;
  if (!hit) hit = pages.map(p => detectFeed(p.html, p.url)).find(Boolean);

  if (!hit && c.type === 'inhouse') {
    // Many product companies keep a Greenhouse board named after their web address, and their own sites often block
    // automated visits. The board reports its own name, so the guess is checked. Studios are skipped: their names are
    // common words (a studio called Elastic is not the software company Elastic).
    const label = domainLabel(c.url);
    if (label && label.length > 3) {
      try {
        const r = await http.get(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(label)}`, { as: 'json', retries: 0 });
        const a = norm(r.body && r.body.name), b = norm(c.name);
        if (a && b && (a === b || a.includes(b) || b.includes(a))) { hit = { type: 'greenhouse', token: label, eu: false }; res.guessed = true; }
      } catch (e) {}
    }
  }
  if (!hit && !pages.length) { res.error = 'Site did not respond'; return res; }
  if (hit) { res.feed = hit; return res; }
  res.linkOnly = pages.map(p => detectLinkOnly(p.html, p.url)).find(Boolean) || null;
  // keep the careers page html for the scan that follows (not saved to disk)
  const cp = pages.find(p => p.url === res.careersUrl);
  if (cp) Object.defineProperty(res, '_html', { value: cp.html, enumerable: false });
  return res;
}

module.exports = { VERSION, resolveCompany, detectFeed, detectLinkOnly, careerLinks };
