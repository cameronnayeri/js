'use strict';
// One small fetch wrapper: timeout, polite per-host pacing, retry on 429/5xx.
// With JOBFINDER_FIXTURES=<dir> it reads saved responses instead of the network (tests).
const fs = require('fs');
const path = require('path');
const { sleep } = require('./util');

const FIX = process.env.JOBFINDER_FIXTURES || '';
const fixIndex = FIX ? JSON.parse(fs.readFileSync(path.join(FIX, 'index.json'), 'utf8')) : null;
const HOST_GAP = { 'remotive.com': 31000, 'himalayas.app': 1500, 'jobicy.com': 2500, 'api.adzuna.com': 1200, 'remoteok.com': 2000 };
const nextAt = new Map();
let UA = 'job-finder/1.0 (personal job search)';
const stats = { requests: 0, failed: 0 };

function setUserAgent(s) { if (s) UA = s; }

async function pace(host) {
  const gap = host in HOST_GAP ? HOST_GAP[host] : 400;
  const now = Date.now();
  const at = Math.max(now, nextAt.get(host) || 0);
  nextAt.set(host, at + gap);
  if (at > now) await sleep(at - now);
}

async function get(url, opts) {
  opts = opts || {};
  stats.requests++;
  if (fixIndex) {
    const f = fixIndex[url];
    if (!f) { stats.failed++; throw new Error('HTTP 404'); }
    const body = fs.readFileSync(path.join(FIX, f), 'utf8');
    return { url: fixIndex['final:' + url] || url, body: opts.as === 'json' ? JSON.parse(body) : body };
  }
  const host = new URL(url).hostname;
  const tries = (opts.retries === undefined ? 2 : opts.retries) + 1;
  let lastErr;
  for (let i = 0; i < tries; i++) {
    await pace(host);
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(opts.timeout || 20000),
        headers: { 'user-agent': UA, accept: opts.as === 'json' ? 'application/json' : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9' }
      });
      if (res.status === 429 || res.status >= 500) {
        const ra = Number(res.headers.get('retry-after')) || 0;
        lastErr = new Error('HTTP ' + res.status);
        if (i < tries - 1) await sleep(Math.min(30000, ra ? ra * 1000 : 1500 * (i + 1)));
        continue;
      }
      if (!res.ok) { lastErr = new Error('HTTP ' + res.status); break; }
      const text = await res.text();
      if (opts.as === 'json') {
        try { return { url: res.url, body: JSON.parse(text) }; }
        catch (e) { lastErr = new Error('Not JSON'); break; }
      }
      return { url: res.url, body: text };
    } catch (e) {
      lastErr = new Error(e.name === 'TimeoutError' ? 'Timed out' : (e.cause && e.cause.code) || e.message || 'Network error');
      if (i < tries - 1) await sleep(1000 * (i + 1));
    }
  }
  stats.failed++;
  throw lastErr || new Error('Request failed');
}

module.exports = { get, setUserAgent, stats, usingFixtures: !!fixIndex };
