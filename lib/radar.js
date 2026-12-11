'use strict';
// 族群監控計算：個股週期漲幅、預估量比、候選股、族群平均、啟動族群
const config = require('./config');
const { pct, avg } = require('./num');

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

module.exports = { buildRows, summarize };
