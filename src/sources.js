'use strict';
// Every source returns postings in one shape:
// { title, company, url, src, via, locs[], remote, workplace, employment, posted, salaryText, pay, text, tags[] }
const http = require('./http');
const S = require('../docs/lib/score.js');
const { htmlToText, decodeEntities, iso } = require('./util');

const enc = encodeURIComponent;
const arr = v => (Array.isArray(v) ? v : v ? [v] : []);
const uniq = a => [...new Set(a.map(s => String(s || '').trim()).filter(Boolean))];
function employment(s) {
  s = String(s || '').toLowerCase().replace(/[_-]/g, ' ');
  if (!s) return null;
  if (/contract|freelance|temp/.test(s)) return 'contract';
  if (/intern/.test(s)) return 'internship';
  if (/part ?time/.test(s)) return 'part-time';
  if (/full ?time|permanent/.test(s)) return 'full-time';
  return null;
}
function workplace(s) {
  s = String(s || '').toLowerCase();
  if (/remote/.test(s)) return 'remote';
  if (/hybrid/.test(s)) return 'hybrid';
  if (/on.?site|office/.test(s)) return 'onsite';
  return null;
}

// ---------------- company boards (applicant tracking systems) ----------------
const ats = {
  async greenhouse(c, token) {
    const r = await http.get(`https://boards-api.greenhouse.io/v1/boards/${enc(token)}/jobs?content=true`, { as: 'json' });
    return arr(r.body.jobs).map(j => {
      const text = htmlToText(j.content);
      const locs = uniq([j.location && j.location.name, ...arr(j.offices).map(o => o.location || o.name)].flatMap(s => String(s || '').split(/\s*[;|]\s*/)));
      return { title: j.title, company: c.name, url: j.absolute_url, src: 'greenhouse', locs, remote: null, posted: iso(j.first_published || j.updated_at), text, tags: arr(j.departments).map(d => d.name) };
    });
  },
  async lever(c, token, eu) {
    const r = await http.get(`https://api.${eu ? 'eu.' : ''}lever.co/v0/postings/${enc(token)}?mode=json`, { as: 'json' });
    return arr(r.body).map(j => {
      const cat = j.categories || {};
      const sr = j.salaryRange;
      return {
        title: j.text, company: c.name, url: j.hostedUrl || j.applyUrl, src: 'lever',
        locs: uniq([cat.location, ...arr(cat.allLocations)]), remote: j.workplaceType === 'remote' ? true : null,
        workplace: workplace(j.workplaceType), employment: employment(cat.commitment), posted: iso(j.createdAt),
        pay: sr && (!sr.currency || sr.currency === 'USD') ? S.payFromNumbers(sr.min, sr.max, sr.interval) : null,
        text: [j.descriptionPlain, j.additionalPlain, arr(j.lists).map(l => l.text + ' ' + htmlToText(l.content)).join(' ')].filter(Boolean).join('\n'),
        tags: uniq([cat.team, cat.department])
      };
    });
  },
  async ashby(c, token) {
    const r = await http.get(`https://api.ashbyhq.com/posting-api/job-board/${enc(token)}?includeCompensation=true`, { as: 'json' });
    return arr(r.body.jobs).filter(j => j.isListed !== false).map(j => {
      const comp = j.compensation || {};
      return {
        title: j.title, company: c.name, url: j.jobUrl || j.applyUrl, src: 'ashby',
        locs: uniq([j.location, ...arr(j.secondaryLocations).map(l => l.location)]), remote: /remote/i.test(j.workplaceType || '') || (j.isRemote === true && !j.workplaceType) ? true : null,
        workplace: workplace(j.workplaceType), employment: employment(j.employmentType), posted: iso(j.publishedAt),
        salaryText: comp.scrapeableCompensationSalarySummary || comp.compensationTierSummary || '',
        text: j.descriptionPlain || htmlToText(j.descriptionHtml), tags: uniq([j.department, j.team])
      };
    });
  },
  async workable(c, token) {
    const r = await http.get(`https://apply.workable.com/api/v1/widget/accounts/${enc(token)}?details=true`, { as: 'json' });
    return arr(r.body.jobs).map(j => ({
      title: j.title, company: c.name, url: j.url || j.application_url || j.shortlink, src: 'workable',
      locs: uniq([[j.city, j.state, j.country].filter(Boolean).join(', ')]), remote: j.telecommuting === true ? true : null,
      employment: employment(j.employment_type), posted: iso(j.published_on || j.created_at), text: htmlToText(j.description), tags: uniq([j.department])
    }));
  },
  async recruitee(c, token) {
    const r = await http.get(`https://${token}.recruitee.com/api/offers/`, { as: 'json' });
    return arr(r.body.offers).map(j => ({
      title: j.title, company: c.name, url: j.careers_url || j.careers_apply_url, src: 'recruitee',
      locs: uniq([j.location || [j.city, j.country].filter(Boolean).join(', ')]), remote: j.remote === true ? true : null,
      employment: employment(j.employment_type_code), posted: iso(j.published_at || j.created_at),
      text: htmlToText((j.description || '') + ' ' + (j.requirements || '')), tags: uniq([j.department])
    }));
  },
  async smartrecruiters(c, token) {
    const r = await http.get(`https://api.smartrecruiters.com/v1/companies/${enc(token)}/postings?limit=100`, { as: 'json' });
    return arr(r.body.content).map(j => {
      const l = j.location || {};
      return {
        title: j.name, company: c.name, url: `https://jobs.smartrecruiters.com/${enc(token)}/${j.id}`, src: 'smartrecruiters',
        // country comes as a lowercase code ("pl"); write it in capitals so a remote job in Poland is not read as open to the US
        locs: uniq([[l.city, l.region, String(l.country || '').toUpperCase()].filter(Boolean).join(', ')]), remote: l.remote === true && /^us$/i.test(l.country || 'us') ? true : null,
        employment: employment(j.typeOfEmployment && j.typeOfEmployment.label), posted: iso(j.releasedDate), text: '', tags: uniq([j.department && j.department.label])
      };
    });
  }
};

// ---------------- careers page scan (studios with no job system) ----------------
// Looks for link and heading text that reads like a design job title. Results are a lead to verify, not a feed.
// A job title names a person's role. Service lists and section headings ("Motion Graphics & Film") do not.
const PERSON = /\b(designers?|directors?|artists?|animators?|illustrators?|technologists?|producers?|strategists?|interns?|internship|leads?|editors?|managers?|videographers?|fellows?|apprentices?|retouchers?|iconographers?|generalists?|coordinators?)\b/i;
// Events and programmes that happen to name a role ("Designer Swap Meet").
const NOT_A_JOB = /\b(meet|meetup|show|talks?|events?|workshops?|awards?|conference|podcast|webinar|panel|night|week|series|program(me)?|spotlight|interview)\b/i;
const NAV_JUNK = /^(design|designers?|our (work|team|designers)|about|contact|services|careers|jobs|work|home|menu|team|people|studio|news|blog|capabilities|what we do|graphic design|brand design|motion design|web design|packaging design|digital design|experience design|product design)$/i;
function scanCareersPage(c, pageUrl, html) {
  const found = new Map();
  const consider = (raw, href) => {
    let t = decodeEntities(String(raw || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    t = t.replace(/^\d{1,2}[.)]?\s+/, '').replace(/\s*(apply( now)?|learn more|view( (job|role|position))?|read more)\s*$/i, '').replace(/^\s*(we'?re hiring( an?)?:?|now hiring:?|open (role|position):?|hiring:?)\s*/i, '').trim();
    if (t.length < 6 || t.length > 80 || NAV_JUNK.test(t)) return;
    if (t.split(' ').length > 9 || /[.!?]$/.test(t)) return; // a sentence, not a title
    if (!PERSON.test(t) || NOT_A_JOB.test(t) || !S.roleFamily(t)) return;
    const key = t.toLowerCase();
    let url = pageUrl;
    if (href && !/^(#|mailto:|tel:|javascript:)/i.test(href)) { try { url = new URL(decodeEntities(href), pageUrl).href; } catch (e) {} }
    if (!found.has(key) || (found.get(key).url === pageUrl && url !== pageUrl)) found.set(key, { title: t, url });
  };
  const body = String(html || '').replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, ' ');
  let m;
  const aRe = /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,300}?)<\/a>/gi;
  while ((m = aRe.exec(body))) consider(m[2], m[1]);
  const hRe = /<(h[1-6]|li|strong|b|dt|summary|button)\b[^>]*>([\s\S]{0,200}?)<\/\1>/gi;
  while ((m = hRe.exec(body))) consider(m[2], null);
  return [...found.values()].slice(0, 25).map(j => {
    // Some pages put the place in the same line as the title ("Designer Remote, US only"). Use it when it says something useful.
    const said = S.locationTier([j.title], null);
    const useful = said.tier === 'remote' || said.tier === 'boston' || said.tier === 'region';
    return {
      title: j.title, company: c.name, url: j.url, src: 'pagescan', locs: uniq([useful ? j.title : c.loc]), remote: said.tier === 'remote' ? true : null, posted: null,
      text: '', tags: [], assumedLoc: !useful
    };
  });
}

// ---------------- broad search feeds ----------------
const CREDIT = {
  remotive: { name: 'Remotive', url: 'https://remotive.com' },
  weworkremotely: { name: 'We Work Remotely', url: 'https://weworkremotely.com' },
  himalayas: { name: 'Himalayas', url: 'https://himalayas.app' },
  jobicy: { name: 'Jobicy', url: 'https://jobicy.com' },
  remoteok: { name: 'Remote OK', url: 'https://remoteok.com' },
  adzuna: { name: 'Adzuna', url: 'https://www.adzuna.com' }
};

const feeds = {
  async remotive() {
    let r = await http.get('https://remotive.com/api/remote-jobs?category=design', { as: 'json' });
    if (!arr(r.body.jobs).length) r = await http.get('https://remotive.com/api/remote-jobs?search=designer', { as: 'json' });
    return arr(r.body.jobs).map(j => ({
      title: j.title, company: j.company_name, url: j.url, src: 'remotive', via: CREDIT.remotive,
      locs: uniq([j.candidate_required_location]), remote: true, employment: employment(j.job_type), posted: iso(j.publication_date),
      salaryText: j.salary || '', text: htmlToText(j.description), tags: uniq([j.category])
    }));
  },
  async weworkremotely() {
    const r = await http.get('https://weworkremotely.com/categories/remote-design-jobs.rss');
    const tag = (item, name) => { const m = item.match(new RegExp('<' + name + '[^>]*>([\\s\\S]*?)</' + name + '>', 'i')); return m ? decodeEntities(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '').trim()) : ''; };
    return (r.body.match(/<item>[\s\S]*?<\/item>/gi) || []).map(item => {
      const full = tag(item, 'title');
      const i = full.indexOf(':');
      return {
        title: i > 0 ? full.slice(i + 1).trim() : full, company: i > 0 ? full.slice(0, i).trim() : '', url: tag(item, 'link') || tag(item, 'guid'),
        src: 'weworkremotely', via: CREDIT.weworkremotely, locs: uniq([tag(item, 'region')]), remote: true,
        employment: employment(tag(item, 'type')), posted: iso(tag(item, 'pubDate')), text: htmlToText(tag(item, 'description')), tags: uniq([tag(item, 'category')])
      };
    });
  },
  async himalayas(cfg) {
    const out = [], seen = new Set();
    for (const q of cfg.himalayasQueries || ['designer']) {
      for (let page = 1; page <= (cfg.himalayasPages || 2); page++) {
        let r;
        try { r = await http.get(`https://himalayas.app/jobs/api/search?q=${enc(q)}&country=US&sort=recent&page=${page}`, { as: 'json', retries: 1 }); }
        catch (e) { if (!out.length) throw e; return out; } // shared keyless allowance ran out: keep what we have
        const jobs = arr(r.body.jobs);
        if (!jobs.length) break;
        for (const j of jobs) {
          if (seen.has(j.guid)) continue; seen.add(j.guid);
          out.push({
            title: j.title, company: j.companyName, url: j.applicationLink || j.guid, src: 'himalayas', via: CREDIT.himalayas,
            locs: uniq(arr(j.locationRestrictions).map(l => (typeof l === 'string' ? l : l && l.name))), remote: true,
            employment: employment(j.employmentType), posted: iso(j.pubDate),
            pay: !j.currency || j.currency === 'USD' ? S.payFromNumbers(j.minSalary, j.maxSalary, j.salaryPeriod) : null,
            text: htmlToText(j.description || j.excerpt), tags: uniq([...arr(j.categories), ...arr(j.seniority)])
          });
        }
      }
    }
    return out;
  },
  async jobicy(cfg) {
    const out = [], seen = new Set();
    for (const tag of cfg.jobicyTags || ['designer']) {
      let r;
      try { r = await http.get(`https://jobicy.com/api/jobs?count=100&geo=usa&tag=${enc(tag)}`, { as: 'json' }); }
      catch (e) { if (!out.length) throw e; return out; }
      for (const j of arr(r.body.jobs)) {
        if (seen.has(j.id)) continue; seen.add(j.id);
        out.push({
          title: decodeEntities(j.jobTitle), company: decodeEntities(j.companyName), url: j.url, src: 'jobicy', via: CREDIT.jobicy,
          locs: uniq([j.jobGeo]), remote: true, employment: employment(arr(j.jobType).join(' ')), posted: iso(j.pubDate),
          pay: !j.salaryCurrency || j.salaryCurrency === 'USD' ? S.payFromNumbers(j.salaryMin, j.salaryMax, j.salaryPeriod) : null,
          text: htmlToText(j.jobDescription || j.jobExcerpt), tags: uniq([...arr(j.jobIndustry), j.jobLevel])
        });
      }
    }
    return out;
  },
  async remoteok() {
    const r = await http.get('https://remoteok.com/api', { as: 'json' });
    return arr(r.body).filter(j => j && j.position).map(j => ({
      title: j.position, company: j.company, url: j.url || j.apply_url, src: 'remoteok', via: CREDIT.remoteok,
      locs: uniq([j.location]), remote: true, posted: iso(j.date),
      pay: S.payFromNumbers(j.salary_min, j.salary_max, 'year'), text: htmlToText(j.description), tags: arr(j.tags)
    }));
  },
  // Local, on-site and hybrid listings around Boston. Needs a free Adzuna key (see README).
  async adzuna(cfg) {
    const id = process.env.ADZUNA_APP_ID, key = process.env.ADZUNA_APP_KEY;
    if (!id || !key) { const e = new Error('No Adzuna key set, skipped'); e.skipped = true; throw e; }
    const a = cfg.adzuna || {}, out = [], seen = new Set();
    for (const q of a.queries || ['graphic designer']) {
      for (let page = 1; page <= (a.pages || 1); page++) {
        const u = `https://api.adzuna.com/v1/api/jobs/${a.country || 'us'}/search/${page}?app_id=${enc(id)}&app_key=${enc(key)}&results_per_page=50&what=${enc(q)}&where=${enc(a.where || 'Boston, MA')}&distance=${a.distanceKm || 40}&max_days_old=${a.maxDaysOld || 30}&sort_by=date&content-type=application/json`;
        const r = await http.get(u, { as: 'json' });
        const res = arr(r.body.results);
        for (const j of res) {
          if (seen.has(j.id)) continue; seen.add(j.id);
          out.push({
            title: htmlToText(j.title), company: (j.company && j.company.display_name) || '', url: j.redirect_url, src: 'adzuna', via: CREDIT.adzuna,
            locs: uniq([j.location && j.location.display_name && (/\b[A-Z]{2}\b/.test(j.location.display_name) ? j.location.display_name : j.location.display_name + ', MA')]), remote: null,
            employment: employment([j.contract_type, j.contract_time].join(' ')), posted: iso(j.created),
            pay: String(j.salary_is_predicted) === '1' ? null : S.payFromNumbers(j.salary_min, j.salary_max, 'year'), text: htmlToText(j.description), tags: uniq([j.category && j.category.label])
          });
        }
        if (res.length < 50) break;
      }
    }
    return out;
  }
};

module.exports = { ats, feeds, scanCareersPage, CREDIT };
