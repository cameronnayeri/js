#!/usr/bin/env node
'use strict';
// Collects design jobs from (1) every company on companies.json and (2) broad job feeds,
// filters to design roles, scores them, and writes docs/data for the dashboard.
const fs = require('fs');
const path = require('path');
const http = require('./http');
const S = require('../docs/lib/score.js');
const { ats, feeds, scanCareersPage, CREDIT } = require('./sources');
const { resolveCompany, VERSION: RESOLVER_VERSION } = require('./resolve');
const { norm, jobId, snippet, mapPool } = require('./util');

const ROOT = path.join(__dirname, '..');
const OUT = process.env.JOBFINDER_OUT || ROOT; // tests write somewhere else
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const args = process.argv.slice(2);
const flag = n => args.includes('--' + n);
const DAY = 864e5;

async function main() {
  const cfg = read(process.env.JOBFINDER_CONFIG || path.join(ROOT, 'config.json'), {});
  const companies = read(process.env.JOBFINDER_COMPANIES || path.join(ROOT, 'companies.json'), []);
  const statePath = path.join(OUT, 'data', 'state.json');
  const state = read(statePath, { firstRun: null, jobs: {}, resolved: {} });
  const ratings = (read(path.join(ROOT, 'interests.json'), {}).ratings) || {};
  // Older entries carry loose tags instead of industry slugs. Translate them.
  const TAG_IND = { games: 'video-game-studios-and-publishers', music: 'music-streaming-and-music-tech', electronics: 'consumer-electronics', sneakers: 'sneakers-and-footwear', cars: 'car-makers', furniture: 'high-end-furniture', anime: 'anime-and-manga', cards: 'trading-cards-and-collectibles', japan: 'japanese-companies-and-brands', art: 'art-museums' };
  const TYPE_IND = { studio: 'brand-identity-studios', agency: 'advertising-agencies', motion: 'motion-design-studios', experiential: 'museum-and-exhibition-design-firms', type: 'type-foundries' };
  const pretty = slug => { const t = String(slug).replace(/-/g, ' ').replace(/\bchildren s\b/, "children's"); return t.charAt(0).toUpperCase() + t.slice(1); };
  function bestIndustry(c) {
    let inds = Array.isArray(c.ind) && c.ind.length ? c.ind.slice() : [];
    if (!inds.length) {
      for (const t of c.tags || []) { if (t === 'packaging') inds.push(c.type === 'inhouse' ? 'packaged-food-and-snacks' : 'packaging-design-studios'); else if (TAG_IND[t]) inds.push(TAG_IND[t]); }
      if (!inds.length && TYPE_IND[c.type]) inds.push(TYPE_IND[c.type]);
    }
    const rated = inds.filter(k => ratings[k]).sort((a, b) => ratings[b] - ratings[a]);
    if (!rated.length) return null;
    const mean = rated.reduce((t, k) => t + ratings[k], 0) / rated.length;
    return { n: Math.round(mean), label: rated.slice(0, 2).map(pretty).join(' and ').replace(/ and (\w)/, (m, c) => ' and ' + c.toLowerCase()) };
  }
  const now = Date.now(), nowIso = new Date(now).toISOString();
  http.setUserAgent(cfg.userAgent);
  const excluded = (cfg.excludeCompanies || []).map(norm).filter(Boolean);
  const isExcluded = name => { const n = norm(name); return excluded.some(x => n.includes(x)); };
  const raw = [], sources = [], companyRows = [];

  // ---------- 1. the company list ----------
  const list = companies.filter(c => c && c.name && c.url && !isExcluded(c.name));
  if (!flag('feeds-only')) {
    // a. find where each company posts
    const found = await mapPool(list, cfg.concurrency || 6, async c => {
      const key = norm(c.name);
      let res = state.resolved[key], html = null;
      const age = res ? now - Date.parse(res.at) : Infinity;
      const stale = !res || res.v !== RESOLVER_VERSION || flag('resolve-all') || age > (res.error ? 3 : res.feed ? 30 : 10) * DAY;
      if (stale) { res = await resolveCompany(c); html = res._html || null; state.resolved[key] = res; }
      return { c, key, res, html };
    });
    // b. a parent and its label often share one job board (Hasbro and Wizards of the Coast): read it once
    const claimed = new Map();
    for (const f of found) {
      if (!f.res.feed) continue;
      const k = f.res.feed.type + ':' + String(f.res.feed.token).toLowerCase();
      if (claimed.has(k)) f.sharedWith = claimed.get(k); else claimed.set(k, f.c.name);
    }
    // c. read the jobs
    await mapPool(found, cfg.concurrency || 6, async ({ c, key, res, html, sharedWith }) => {
      const row = { name: c.name, url: c.url, type: c.type || '', loc: c.loc || '', tags: c.tags || [], status: '', feed: '', careersUrl: res.careersUrl || c.careers || '', total: 0, design: 0, note: '' };
      companyRows.push(row);
      try {
        let jobs = [];
        if (res.feed && sharedWith) {
          row.feed = res.feed.type; row.status = 'feed'; row.note = 'Shares a job board with ' + sharedWith + '. Its jobs are listed there.';
        } else if (res.feed) {
          row.feed = res.feed.type; row.status = 'feed';
          if (res.guessed) row.note = 'Job board matched by name. Confirm it is the right company.';
          try { jobs = await ats[res.feed.type](c, res.feed.token, res.feed.eu); }
          catch (e) { if (/HTTP 404/.test(e.message)) state.resolved[key].at = new Date(0).toISOString(); throw e; } // board moved: look again next run
        } else if (res.linkOnly) {
          row.status = 'manual'; row.feed = res.linkOnly; row.note = 'Uses ' + res.linkOnly + ', which has no open feed. Check it by hand.';
        } else if (res.careersUrl) {
          row.status = 'scan'; row.feed = 'page scan';
          if (!html) html = (await http.get(res.careersUrl, { retries: 0, timeout: 15000 })).body;
          jobs = scanCareersPage(c, res.careersUrl, html);
        } else {
          row.status = res.error ? 'error' : 'manual';
          row.note = res.error || 'No careers page found. Check the site by hand.';
        }
        row.total = jobs.length;
        const best = bestIndustry(c);
        for (const j of jobs) { j.fromMaster = true; j.companyUrl = c.url; j.companyType = c.type; j.companyTags = c.tags; if (best) { j.companyRating = best.n; j.companyIndustry = best.label; } raw.push(j); }
      } catch (e) { row.status = 'error'; row.note = e.message; }
    });
    const by = s => companyRows.filter(r => r.status === s).length;
    sources.push({ key: 'companies', label: 'Your company list', ok: true, fetched: raw.length, kept: 0, note: `${list.length} companies checked. Job feed: ${by('feed')}. Careers page scan: ${by('scan')}. Check by hand: ${by('manual')}. Could not reach: ${by('error')}.` });
  }

  // ---------- 2. broad search ----------
  if (!flag('companies-only')) {
    await Promise.all(Object.keys(feeds).map(async key => {
      const src = { key, label: CREDIT[key].name, credit: CREDIT[key], ok: false, fetched: 0, kept: 0, note: '' };
      sources.push(src);
      if (cfg.feeds && cfg.feeds[key] === false) { src.note = 'Turned off in config.json'; src.skipped = true; return; }
      try { const jobs = await feeds[key](cfg); src.fetched = jobs.length; src.ok = true; raw.push(...jobs); }
      catch (e) { src.note = e.message; src.skipped = !!e.skipped; }
    }));
  }

  // ---------- 3. filter, read, merge ----------
  const masterByName = new Map(list.map(c => [norm(c.name), c]));
  const merged = new Map();
  const srcRank = j => (j.src === 'pagescan' ? 1 : j.via ? 2 : 3); // a company's own board beats a feed, a feed beats a page scan
  for (const j of raw) {
    if (!j.title || !j.company || !j.url || isExcluded(j.company)) continue;
    if (!j.fromMaster) {
      const m = masterByName.get(norm(j.company));
      if (m) { j.fromMaster = true; j.companyUrl = m.url; j.companyType = m.type; j.companyTags = m.tags; const best = bestIndustry(m); if (best) { j.companyRating = best.n; j.companyIndustry = best.label; } }
      if (j.posted && now - Date.parse(j.posted) > (cfg.maxAgeDays || 60) * DAY) continue;
    }
    const f = S.extract(j, j.text);
    if (!f) continue;
    const id = jobId(j.company, j.title);
    const job = {
      id, title: String(j.title).trim(), company: String(j.company).trim(), url: j.url, src: j.src, via: j.via || null,
      locs: j.locs || [], remote: j.remote === true ? true : null, workplace: j.workplace || null, employment: j.employment || null,
      posted: j.posted || null, snippet: snippet(j.text, 520), fromMaster: !!j.fromMaster, companyUrl: j.companyUrl || '',
      assumedLoc: !!j.assumedLoc, f
    };
    const prev = merged.get(id);
    if (!prev) { merged.set(id, job); continue; }
    // same job seen twice: keep the better source, pool the locations and pay
    const keep = srcRank(job) > srcRank(prev) ? job : prev, other = keep === job ? prev : job;
    keep.locs = [...new Set([...keep.locs, ...(other.assumedLoc ? [] : other.locs)])];
    keep.remote = keep.remote || other.remote;
    const loc = S.locationTier(keep.locs, keep.remote);
    keep.f.tier = loc.tier; keep.f.remoteElsewhere = loc.remoteElsewhere;
    keep.f.pay = keep.f.pay || other.f.pay; keep.posted = keep.posted || other.posted;
    keep.snippet = keep.snippet || other.snippet; keep.fromMaster = keep.fromMaster || other.fromMaster;
    keep.employment = keep.employment || other.employment;
    keep.f.interests = [...new Set([...keep.f.interests, ...other.f.interests])];
    keep.f.rating = keep.f.rating || other.f.rating;
    merged.set(id, keep);
  }

  // ---------- 4. remember when each job first showed up ----------
  if (!state.firstRun) state.firstRun = nowIso;
  const jobs = [...merged.values()];
  for (const j of jobs) {
    const s = state.jobs[j.id] || (state.jobs[j.id] = { first: nowIso });
    s.last = nowIso; j.firstSeen = s.first;
  }
  // A failed source should not make its jobs look closed, so only forget jobs unseen for 30 days.
  for (const id in state.jobs) if (now - Date.parse(state.jobs[id].last) > 30 * DAY) delete state.jobs[id];
  for (const k in state.resolved) if (!masterByName.has(k)) delete state.resolved[k];

  jobs.forEach(j => { j._s = S.score(j, {}, now).score; });
  jobs.sort((a, b) => b._s - a._s || a.company.localeCompare(b.company));
  jobs.forEach(j => { delete j._s; });

  // ---------- 5. tallies for the dashboard ----------
  const kept = {}, perCompany = {};
  for (const j of jobs) { kept[j.via ? j.src : 'companies'] = (kept[j.via ? j.src : 'companies'] || 0) + 1; perCompany[norm(j.company)] = (perCompany[norm(j.company)] || 0) + 1; }
  for (const s of sources) s.kept = kept[s.key] || 0;
  for (const r of companyRows) r.design = perCompany[norm(r.name)] || 0;
  companyRows.sort((a, b) => b.design - a.design || a.name.localeCompare(b.name));
  const disc = new Map();
  for (const j of jobs) {
    if (j.fromMaster) continue;
    const d = disc.get(norm(j.company)) || { name: j.company, count: 0, example: j.title, url: j.url };
    d.count++; disc.set(norm(j.company), d);
  }
  const discovered = [...disc.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 300);

  const data = {
    meta: { generated: nowIso, firstRun: state.firstRun, sample: http.usingFixtures || undefined, jobs: jobs.length, requests: http.stats.requests },
    jobs, companies: companyRows, discovered, sources, boards: cfg.boards || []
  };
  fs.mkdirSync(path.join(OUT, 'docs', 'data'), { recursive: true });
  fs.mkdirSync(path.join(OUT, 'data'), { recursive: true });
  fs.writeFileSync(path.join(OUT, 'docs', 'data', 'jobs.json'), JSON.stringify(data));
  fs.writeFileSync(path.join(OUT, 'docs', 'data', 'jobs.js'), 'window.__JOBFINDER__ = ' + JSON.stringify(data) + ';\n');
  fs.writeFileSync(statePath, JSON.stringify(state, null, 1));

  const tiers = {};
  for (const j of jobs) tiers[j.f.tier] = (tiers[j.f.tier] || 0) + 1;
  console.log(`${jobs.length} design jobs kept from ${raw.length} postings read (${http.stats.requests} requests, ${http.stats.failed} failed)`);
  console.log('by location:', JSON.stringify(tiers));
  for (const s of sources) console.log(` ${s.ok ? 'ok  ' : s.skipped ? 'skip' : 'FAIL'} ${s.label.padEnd(20)} read ${String(s.fetched).padStart(5)}  kept ${String(s.kept).padStart(4)}  ${s.note || ''}`);
  const live = sources.filter(s => !s.skipped);
  if (live.length && live.every(s => !s.ok || (s.key === 'companies' && !s.fetched)) && !jobs.length) { console.error('Every source failed.'); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
