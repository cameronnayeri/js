'use strict';
// Runs the whole collector against saved responses (no network) and checks what comes out.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const S = require('../docs/lib/score.js');

const ROOT = path.join(__dirname, '..');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'jobfinder-'));
const env = { ...process.env, JOBFINDER_FIXTURES: path.join(__dirname, 'fixtures'), JOBFINDER_COMPANIES: path.join(__dirname, 'fixtures', 'companies.json'), JOBFINDER_OUT: OUT };
delete env.ADZUNA_APP_ID; delete env.ADZUNA_APP_KEY;
const run = () => execFileSync('node', [path.join(ROOT, 'src', 'collect.js')], { env, encoding: 'utf8' });
const log = run();
const data = JSON.parse(fs.readFileSync(path.join(OUT, 'docs', 'data', 'jobs.json'), 'utf8'));
const job = (company, title) => data.jobs.find(j => j.company === company && j.title === title);
const co = name => data.companies.find(c => c.name === name);
const src = key => data.sources.find(s => s.key === key);

test('finds a Greenhouse board from a careers page embed', () => {
  assert.equal(co('Halden & Pike').feed, 'greenhouse');
  assert.ok(job('Halden & Pike', 'Senior Motion Designer'));
  assert.equal(job('Halden & Pike', 'Software Engineer'), undefined);
});
test('merges the same job from a board and a feed, keeping the board link', () => {
  const all = data.jobs.filter(j => j.company === 'Halden & Pike' && j.title === 'Brand Designer');
  assert.equal(all.length, 1);
  assert.equal(all[0].src, 'greenhouse');
  assert.equal(all[0].f.tier, 'remote');
  assert.equal(all[0].f.pay.min, 78000);
  assert.deepEqual(all[0].f.interests.sort(), ['games', 'music']);
});
test('scans a plain careers page for job titles and skips menu links', () => {
  const c = co('Tidewater Type Co');
  assert.equal(c.status, 'scan');
  const titles = data.jobs.filter(j => j.company === c.name).map(j => j.title).sort();
  assert.deepEqual(titles, ['Junior Designer', 'Motion Designer (Contract)']);
  assert.equal(job(c.name, 'Junior Designer').url, 'https://tidewatertype.example/jobs/junior-designer');
  assert.equal(job(c.name, 'Junior Designer').f.tier, 'boston');
  assert.equal(job(c.name, 'Junior Designer').assumedLoc, true);
});
test('reports job systems with no feed, and dead sites, without failing the run', () => {
  assert.equal(co('Northlight Audio').status, 'manual');
  assert.equal(co('Northlight Audio').feed, 'Workday');
  assert.equal(co('Ember Field').status, 'error');
});
test('reads Lever and Ashby boards, pay and workplace', () => {
  const g = job('Quarry Games', 'Graphic Designer, Games');
  assert.equal(g.f.tier, 'boston'); assert.equal(g.workplace, 'hybrid'); assert.equal(g.f.pay.hourlyMin, 36);
  assert.equal(job('Quarry Games', 'Game Designer'), undefined);
  const p = job('Osei Studio', 'Packaging Designer');
  assert.equal(p.employment, 'contract'); assert.equal(p.f.pay.max, 90000); assert.equal(p.f.tier, 'remote');
  assert.equal(job('Osei Studio', 'Hidden Designer'), undefined);
});
test('accepts a guessed Greenhouse board only when its name matches', () => {
  assert.equal(co('Larkmoor').feed, 'greenhouse');
  assert.ok(job('Larkmoor', 'Art Director'));
  assert.notEqual(co('Vesper Works').feed, 'greenhouse');
});
test('never shows the excluded employer', () => {
  assert.equal(data.jobs.filter(j => /selbert/i.test(j.company)).length, 0);
  assert.equal(co('Selbert Perkins Design'), undefined);
});
test('treats remote jobs closed to the US as elsewhere, and drops stale feed posts', () => {
  const v = job('Pinecrest Labs', 'Visual Designer');
  assert.equal(v.f.tier, 'relocate'); assert.equal(v.f.remoteElsewhere, true);
  assert.equal(job('Old Posting Co', 'Graphic Designer'), undefined);
});
test('keeps partial feed results and reports failed and skipped sources', () => {
  assert.equal(src('himalayas').ok, true); assert.equal(src('himalayas').kept, 2);
  assert.equal(src('remoteok').ok, false); assert.ok(src('remoteok').note);
  assert.equal(src('adzuna').skipped, true);
  assert.equal(job('Kite & Anchor', 'Motion Graphics Designer').f.pay.period, 'hour');
  assert.equal(job('Fernhollow', 'Illustrator').f.pay.hourlyMax, 40);
});
test('ranks by the rules: location, level, pay floor, subject', () => {
  const sc = (c, t, floor) => S.score(job(c, t), { floor }, Date.parse(data.meta.generated)).score;
  assert.ok(sc('Halden & Pike', 'Brand Designer') > sc('Halden & Pike', 'Senior Motion Designer'));
  assert.ok(sc('Quarry Games', 'Graphic Designer, Games') > sc('Pinecrest Labs', 'Senior Product Designer'));
  assert.ok(sc('Maple Row', 'Graphic Designer') > sc('Maple Row', 'Junior Graphic Designer'));
  assert.ok(sc('Maple Row', 'Graphic Designer', 35) < sc('Maple Row', 'Graphic Designer', 0)); // $25 to $29/hr sits under a $35 floor
  assert.ok(sc('Halden & Pike', 'Brand Designer', 35) > sc('Halden & Pike', 'Brand Designer', 0));
  assert.ok(sc('Pinecrest Labs', 'Visual Designer') < 30);
});
test('remembers first-seen dates between runs', () => {
  const first = job('Larkmoor', 'Art Director').firstSeen;
  run();
  const again = JSON.parse(fs.readFileSync(path.join(OUT, 'docs', 'data', 'jobs.json'), 'utf8'));
  assert.equal(again.jobs.find(j => j.company === 'Larkmoor').firstSeen, first);
  assert.equal(again.jobs.length, data.jobs.length);
});
test('dashboard data file is valid script', () => {
  const js = fs.readFileSync(path.join(OUT, 'docs', 'data', 'jobs.js'), 'utf8');
  const w = {}; new Function('window', js)(w);
  assert.equal(w.__JOBFINDER__.jobs.length, data.jobs.length);
  assert.match(log, /design jobs kept/);
});

test('rules fixed after the first live run', () => {
  const { scanCareersPage } = require('../src/sources');
  assert.equal(S.level('Director, Visual Design'), 'director');
  assert.equal(S.level('Associate Director, Creative (Visual Design)'), 'senior');
  assert.equal(S.level('Art Director'), 'senior');
  assert.equal(S.level('Creative Director'), 'director');
  assert.equal(S.level('Associate Art Director'), 'mid');
  assert.equal(S.roleFamily('Technical Operations Specialist - Animation Production'), null);
  assert.equal(S.roleFamily('Senior Animator - Unannounced Game'), 'motion');
  assert.equal(S.roleFamily('2D Animation Lead'), 'motion');
  const html = '<main><a href="/meet">Designer Swap Meet</a><a href="/show">The Art Direction Show</a><h3>Motion Graphics &amp; Film</h3><li>Keen interest in brand identity, logo design, and typography</li><a href="/j/1">01 Freelance Designer</a><a href="/j/2">Senior Designer Remote, US only</a><a href="/j/3">Brand Designer Saigon Full-time</a></main>';
  const got = scanCareersPage({ name: 'X', loc: 'Charleston, SC' }, 'https://x.example/careers', html);
  assert.deepEqual(got.map(j => j.title), ['Freelance Designer', 'Senior Designer Remote, US only', 'Brand Designer Saigon Full-time']);
  assert.equal(S.locationTier(got[1].locs, got[1].remote).tier, 'remote');
  assert.equal(S.locationTier(got[2].locs, got[2].remote).tier, 'relocate');
});
test('a studio is never matched to a job board by name alone', () => {
  assert.notEqual(co('Halcyon').feed, 'greenhouse');
  assert.match(co('Larkmoor').note, /matched by name/);
});
test('two companies on one job board are read once', () => {
  assert.match(co('Larkmoor Press').note, /Shares a job board with Larkmoor/);
  assert.equal(data.jobs.filter(j => j.title === 'Art Director').length, 1);
});

test('a company in a highly rated industry outranks the same job elsewhere', () => {
  const base = { title: 'Graphic Designer', company: 'X', locs: ['Boston, MA'] };
  const hi = S.extract({ ...base, companyRating: 10, companyIndustry: 'Sneakers and footwear' }, '');
  const lo = S.extract({ ...base, companyRating: 3, companyIndustry: 'Insurance' }, '');
  const none = S.extract(base, '');
  const sc = f => S.score({ f, fromMaster: true }, {}, 0).score;
  assert.ok(sc(hi) > sc(none) && sc(none) > sc(lo));
});
