'use strict';
const ZONES = { TW: 'Asia/Taipei', JP: 'Asia/Tokyo', US: 'America/New_York' };

function parts(date, zone) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, weekday: 'short' });
  const o = {};
  for (const p of f.formatToParts(date)) o[p.type] = p.value;
  if (o.hour === '24') o.hour = '00';
  return { date: `${o.year}-${o.month}-${o.day}`, time: `${o.hour}:${o.minute}:${o.second}`, minutes: Number(o.hour) * 60 + Number(o.minute), weekday: o.weekday };
}

const SESSIONS = { TW: [[9 * 60, 13 * 60 + 30]], JP: [[9 * 60, 11 * 60 + 30], [12 * 60 + 30, 15 * 60 + 30]], US: [[9 * 60 + 30, 16 * 60]] };

function isWeekday(p) { return !['Sat', 'Sun'].includes(p.weekday); }

function marketState(market, now = new Date()) {
  const p = parts(now, ZONES[market]);
  if (!isWeekday(p)) return { open: false, phase: 'closed', ...p };
  const s = SESSIONS[market];
  for (const [a, b] of s) if (p.minutes >= a && p.minutes < b) return { open: true, phase: 'open', ...p };
  if (p.minutes < s[0][0]) return { open: false, phase: 'pre', ...p };
  return { open: false, phase: 'post', ...p };
}

// 盤中經過比例（供預估量比線性換算）
function sessionFraction(market, now = new Date()) {
  const p = parts(now, ZONES[market]);
  const s = SESSIONS[market];
  const total = s.reduce((a, [x, y]) => a + y - x, 0);
  let done = 0;
  for (const [a, b] of s) done += Math.max(0, Math.min(p.minutes, b) - a);
  return Math.min(1, Math.max(done / total, 1 / total));
}

function rocToIso(roc) { // 1151210 或 115/12/10 -> 2026-12-10
  const s = String(roc).replace(/\//g, '');
  const y = Number(s.slice(0, s.length - 4)) + 1911;
  return `${y}-${s.slice(-4, -2)}-${s.slice(-2)}`;
}
function compact(iso) { return iso.replace(/-/g, ''); }
function isoFromCompact(s) { return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`; }

function recentWeekdays(n, from = new Date(), zone = ZONES.TW) {
  const out = [];
  let d = new Date(from.getTime());
  while (out.length < n) {
    const p = parts(d, zone);
    if (isWeekday(p)) out.push(p.date);
    d = new Date(d.getTime() - 86400000);
  }
  return out;
}

module.exports = { ZONES, parts, marketState, sessionFraction, rocToIso, compact, isoFromCompact, recentWeekdays, SESSIONS };
