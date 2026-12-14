'use strict';
const crypto = require('crypto');

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', hellip: '...', bull: ' ', middot: ' ' };
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => (n.toLowerCase() in ENT ? ENT[n.toLowerCase()] : m));
}
function safeChar(n) { try { return String.fromCodePoint(n); } catch (e) { return ' '; } }

function htmlToText(html) {
  let s = String(html || '');
  if (/&lt;\w/.test(s) && !/<\w/.test(s)) s = decodeEntities(s); // escaped HTML (Greenhouse)
  s = s.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|ul|ol)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(s).replace(/[ \t\r\f\v]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}

function snippet(text, n) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), n - 40)) + '...';
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/\b(inc|llc|ltd|co|corp|corporation|company|gmbh|the)\b/g, ' ').replace(/[^a-z0-9]+/g, '');
}
function jobId(company, title) {
  const t = String(title || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  return crypto.createHash('sha1').update(norm(company) + '|' + t).digest('hex').slice(0, 12);
}
function iso(d) {
  if (d === null || d === undefined || d === '') return null;
  let t = typeof d === 'number' ? (d < 1e11 ? d * 1000 : d) : Date.parse(d);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function mapPool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}
function domainLabel(url) {
  try { const h = new URL(url).hostname.replace(/^www\./, ''); return h.split('.')[0]; } catch (e) { return ''; }
}
module.exports = { decodeEntities, htmlToText, snippet, norm, jobId, iso, sleep, mapPool, domainLabel };
