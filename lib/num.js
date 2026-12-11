'use strict';
function num(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).replace(/<[^>]*>/g, '').replace(/,/g, '').trim();
  if (!s || s === '--' || s === '-' || s === '---' || s === 'X' || s === '除權息') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
function pct(a, b) { return a != null && b ? (a / b - 1) * 100 : null; }
function avg(arr) { const v = arr.filter(x => x != null && Number.isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; }
function round(n, d = 2) { return n == null ? null : Math.round(n * 10 ** d) / 10 ** d; }
module.exports = { num, pct, avg, round };
