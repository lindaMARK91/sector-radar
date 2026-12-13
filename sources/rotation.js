'use strict';
// 台股族群輪動：以官方收盤計算各族群（成員簡單平均）相對全市場（普通股等權平均）的強弱，以及 5 個交易日前的變化與名次走勢
const store = require('../lib/store');
const tw = require('./tw');

const LOOKBACKS = [1, 5, 20, 60];
const EXCHANGES = ['all', 'tse', 'otc'];
const TREND_DAYS = 6;   // 名次走勢顯示的交易日數
const SHIFT = 5;        // 縱軸：和幾個交易日前的相對強弱比較
const MIN_MEMBERS = 3;  // 有效成員少於此數的族群不列入

const avg = a => { const v = a.filter(x => x != null && Number.isFinite(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const r2 = x => (x == null ? null : Math.round(x * 100) / 100);

function compute(hist, universe) {
  const H = hist.length;
  const stocks = (universe?.stocks || []);
  // 收盤序列：無成交日往前找最近收盤（最多 5 天）
  const closeAt = (code, i) => { for (let j = i; j >= 0 && j > i - 6; j--) { const d = hist[j]; const c = (d.tse[code] || d.otc[code])?.close; if (c != null) return c; } return null; };
  const out = { dates: hist.map(d => d.date), views: {} };
  const need = Math.max(...LOOKBACKS) + SHIFT + TREND_DAYS;
  if (H < 2) return out;
  for (const ex of EXCHANGES) {
    const members = stocks.filter(s => ex === 'all' || s.market === ex);
    const bySector = new Map();
    for (const s of members) { if (!bySector.has(s.industry)) bySector.set(s.industry, []); bySector.get(s.industry).push(s.code); }
    for (const n of LOOKBACKS) {
      // 每個交易日 i：個股 n 日報酬 → 市場等權平均、族群平均、相對強弱
      const days = [];
      for (let i = Math.max(n, H - (SHIFT + TREND_DAYS)); i < H; i++) {
        const ret = {};
        for (const s of members) { const a = closeAt(s.code, i), b = closeAt(s.code, i - n); ret[s.code] = a != null && b ? (a / b - 1) * 100 : null; }
        const market = avg(Object.values(ret));
        const sec = {};
        for (const [name, codes] of bySector) {
          const vals = codes.map(c => ret[c]).filter(v => v != null);
          if (vals.length < MIN_MEMBERS) continue;
          const r = avg(vals);
          sec[name] = { ret: r, rel: market != null ? r - market : null, n: vals.length, up: vals.filter(v => v > 0).length };
        }
        // 成交值占比（收盤價×成交股數）：只有當日，跟 n 無關
        const val = {}; let total = 0;
        for (const [name, codes] of bySector) { let v = 0; for (const c of codes) { const x = hist[i].tse[c] || hist[i].otc[c]; if (x?.close && x?.volume) v += x.close * x.volume; } val[name] = v; total += v; }
        const ranked = Object.entries(sec).filter(([, x]) => x.rel != null).sort((a, b) => b[1].rel - a[1].rel);
        ranked.forEach(([name], k) => { sec[name].rank = k + 1; });
        for (const name of Object.keys(sec)) sec[name].share = total ? val[name] / total * 100 : null;
        days.push({ date: hist[i].date, market, sec });
      }
      if (!days.length) continue;
      const today = days.at(-1), past = days.length > SHIFT ? days.at(-1 - SHIFT) : null;
      const trendDays = days.slice(-TREND_DAYS);
      const shareAvg = name => avg(days.slice(-1 - SHIFT, -1).map(d => d.sec[name]?.share));
      const sectors = Object.entries(today.sec).map(([name, x]) => {
        const p = past?.sec[name];
        const shareBase = shareAvg(name);
        return {
          name, members: x.n, up: x.up, ret: r2(x.ret), rel: r2(x.rel), relPast: r2(p?.rel), momentum: p?.rel != null && x.rel != null ? r2(x.rel - p.rel) : null,
          rank: x.rank, rankPast: p?.rank ?? null, rankChange: p?.rank != null ? p.rank - x.rank : null,
          trend: trendDays.map(d => d.sec[name]?.rank ?? null),
          share: r2(x.share), shareChange: x.share != null && shareBase != null ? r2(x.share - shareBase) : null,
          quadrant: x.rel == null || p?.rel == null ? null : x.rel >= 0 ? (x.rel - p.rel >= 0 ? 'lead-up' : 'lead-down') : (x.rel - p.rel >= 0 ? 'lag-up' : 'lag-down'),
        };
      }).sort((a, b) => a.rank - b.rank);
      out.views[`${ex}-${n}`] = { exchange: ex, lookback: n, date: today.date, pastDate: past?.date || null, trendDates: trendDays.map(d => d.date), market: r2(today.market), marketPast: r2(past?.market), sectors };
    }
  }
  out.basis = {
    sectorReturn: '族群報酬＝族群內普通股 N 日報酬的簡單平均（不加權），只計入有收盤資料的成員；成員少於 3 檔的族群不列入。',
    market: '大盤基準＝同範圍（上市／上櫃／全部）所有普通股 N 日報酬的等權平均，不是加權指數。',
    x: `橫軸「相對強弱」＝族群報酬減大盤基準，單位為百分點。`,
    y: `縱軸「動能」＝今天的相對強弱減 ${SHIFT} 個交易日前的相對強弱。往上代表相對強弱在擴大。`,
    share: '成交值占比＝族群收盤價×成交股數合計占全體的比例，和前 5 日平均比較；這是成交熱度，不是資金淨流入。',
    source: '證交所、櫃買中心每日官方收盤（盤後更新，盤中不變）。',
  };
  out.need = need;
  return out;
}

function snapshot() {
  const hist = tw.loadHistory(Math.max(...LOOKBACKS) + SHIFT + TREND_DAYS + 6);
  return { ...compute(hist, store.get('tw/universe')), historyDays: hist.length, status: store.status('tw-history') };
}

module.exports = { compute, snapshot, LOOKBACKS, EXCHANGES };
