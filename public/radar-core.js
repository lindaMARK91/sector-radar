// 族群監控計算：個股週期漲幅、預估量比、候選股、族群平均、啟動族群
// 伺服器與瀏覽器共用（靜態網站模式在瀏覽器計算）
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Radar = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';
const config = { candidate: { minChange: 3, minVolumeRatio: 1.5, minCount: 5 } }; // 與 lib/config.js 相同
const pct = (a, b) => (a != null && b ? (a / b - 1) * 100 : null);
const avg = arr => { const v = arr.filter(x => x != null && Number.isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

// period: 'day' | '5' | '20' | '60'（交易日）
function buildRows(daily, liveQuotes, { period = 'day', fraction = 1, live = true } = {}) {
  const q = new Map((liveQuotes || []).map(x => [x.code, x]));
  return daily.map(s => {
    const lq = live ? q.get(s.code) : null;
    const price = lq?.price ?? s.lastClose ?? null;
    const prev = lq?.previousClose ?? null;
    const dayChange = lq ? pct(lq.price, lq.previousClose) : s.returns?.[1] ?? null;
    let change = dayChange;
    if (period !== 'day') {
      // 以歷史 N 日報酬為基礎，盤中再疊上今日漲跌
      const base = s.returns?.[period];
      change = lq && base != null && s.lastClose ? pct(price, s.lastClose / (1 + base / 100)) : base ?? null;
    }
    // 盤中：目前量÷經過比例÷近 20 日均量（線性換算）；盤後：最近一日量÷其前 20 日均量
    const vol = lq ? lq.volume ?? null : s.lastVolume ?? null;
    const volumeRatio = lq ? (vol != null && s.avgVolume20 ? vol / fraction / s.avgVolume20 : null) : (vol != null && s.avgVolume20Prev ? vol / s.avgVolume20Prev : null);
    const candidate = dayChange != null && volumeRatio != null && dayChange >= config.candidate.minChange && volumeRatio >= config.candidate.minVolumeRatio;
    const breakout20 = price != null && s.high20 != null ? price > s.high20 : null;
    return { code: s.code, name: s.name, market: s.market, sector: s.sector || s.industry, price, previousClose: prev, change, dayChange, volume: vol, volumeRatio, candidate, breakout20 };
  });
}

function summarize(rows) {
  const priced = rows.filter(r => r.change != null);
  const up = priced.filter(r => r.change > 0).length, down = priced.filter(r => r.change < 0).length;
  const bySector = new Map();
  for (const r of rows) { if (!bySector.has(r.sector)) bySector.set(r.sector, []); bySector.get(r.sector).push(r); }
  const sectors = [...bySector.entries()].map(([name, members]) => {
    const withData = members.filter(m => m.change != null);
    const candidates = members.filter(m => m.candidate);
    return {
      name, count: members.length, dataCount: withData.length,
      average: avg(withData.map(m => m.change)), // 依有資料的全體成員計算
      volumeRatio: avg(members.map(m => m.volumeRatio)),
      candidates: candidates.length, active: candidates.length >= config.candidate.minCount,
      members: members.slice().sort((a, b) => (b.change ?? -1e9) - (a.change ?? -1e9)),
    };
  }).sort((a, b) => (b.average ?? -1e9) - (a.average ?? -1e9));
  return {
    marketAverage: avg(priced.map(r => r.change)), up, down, flat: priced.length - up - down, priced: priced.length, total: rows.length,
    candidates: rows.filter(r => r.candidate).length, activeSectors: sectors.filter(s => s.active).length,
    sectors,
    rankings: {
      candidates: rows.filter(r => r.candidate).sort((a, b) => b.change - a.change),
      volumeRatio: rows.filter(r => r.volumeRatio != null).sort((a, b) => b.volumeRatio - a.volumeRatio),
      change: priced.slice().sort((a, b) => b.change - a.change),
    },
  };
}

// 盤中經過比例（供預估量比線性換算）
const SESSIONS = { TW: [[540, 810]], JP: [[540, 690], [750, 930]], US: [[570, 960]] };
const ZONES = { TW: 'Asia/Taipei', JP: 'Asia/Tokyo', US: 'America/New_York' };
function localParts(market, now = new Date()) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: ZONES[market], year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' });
  const o = {}; for (const p of f.formatToParts(now)) o[p.type] = p.value;
  const h = o.hour === '24' ? 0 : Number(o.hour);
  return { date: `${o.year}-${o.month}-${o.day}`, minutes: h * 60 + Number(o.minute), weekend: ['Sat', 'Sun'].includes(o.weekday) };
}
function isOpen(market, now) { const p = localParts(market, now); return !p.weekend && SESSIONS[market].some(([a, b]) => p.minutes >= a && p.minutes < b); }
function sessionFraction(market, now) {
  const p = localParts(market, now); const s = SESSIONS[market];
  const total = s.reduce((a, [x, y]) => a + y - x, 0); let done = 0;
  for (const [a, b] of s) done += Math.max(0, Math.min(p.minutes, b) - a);
  return Math.min(1, Math.max(done / total, 1 / total));
}

return { buildRows, summarize, isOpen, sessionFraction, localParts, config };
});
