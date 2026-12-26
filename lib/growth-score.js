'use strict';
// 成長股選股的計分、淘汰與名單進出規則（純函式）。每晚名單（sources/growth.js）與回測（tools/backtest/run.js）共用這一份，
// 確保「回測過的規則」就是「網站上跑的規則」。
const { avg } = require('./num');

// 權重：投資期 3～6 個月、偏好成長股
const WEIGHTS = { growth: 50, momentum: 25, inst: 10, tech: 10, value: 5 };
const RULES = {
  minTurnover: 30e6,        // 20 日平均成交金額（元）
  maxPe: 60,                // 本益比上限：避開過熱
  maxDist: 35,              // 離季線超過 35% 視為過熱
  minMarginRatio: 130,      // 推估融資維持率下限
  excludeSectors: ['金融保險', '建材營造'], // 金融業沒有毛利率口徑；營建按完工入帳，營收年增忽大忽小
  size: 20, maxPerSector: 5, enterRank: 40,
  keepRank: 80, belowDays: 10, // 依「平均持有約 3 個月」訂的，不是挑回測報酬最高的組合
  entryDist: 15,            // 離季線 15% 以內才算進場位置
};
const FILTERS = {
  sector: '金融與營建（營收口徑不適用）', data: '財報或月營收資料不足', price: '上市未滿 80 個交易日或停止交易', turnover: '20 日平均成交金額低於 3,000 萬元', loss: '近四季或最新一季本業虧損',
  revenue: '近 3 個月營收年增沒有全部為正', hotPe: '本益比高於 60 倍或近四季 EPS 為負', hotDist: '股價離季線超過 35%', margin: '推估融資維持率低於 130%', restricted: '處置股、變更交易或管理股票',
};

const sum = a => a.reduce((x, y) => x + y, 0);
const seasonShift = (s, n) => { const [y, q] = s.split('Q').map(Number); const t = y * 4 + q - 1 + n; return `${Math.floor(t / 4)}Q${(t % 4) + 1}`; };

// 年初累計 → 單季。cum：{ '2026Q3': {rev,gross,op,net,eps}, ... }
function singleQuarter(cum, season) {
  const cur = cum[season]; if (!cur) return null;
  if (season.endsWith('Q1')) return cur;
  const prev = cum[seasonShift(season, -1)]; if (!prev) return null;
  const d = k => (cur[k] != null && prev[k] != null ? cur[k] - prev[k] : null);
  return { rev: d('rev'), gross: d('gross'), op: d('op'), net: d('net'), eps: d('eps') };
}

// 財報特徵：最新單季對去年同季；基期為負或太小時，以營收的 2% 當最小分母，避免除出失真的倍數
function finFeatures(cum) {
  const last = Object.keys(cum || {}).sort().at(-1); if (!last) return null;
  const q = singleQuarter(cum, last), ly = singleQuarter(cum, seasonShift(last, -4));
  const four = [0, -1, -2, -3].map(n => singleQuarter(cum, seasonShift(last, n)));
  if (!q || !ly || four.some(x => !x || x.op == null || x.eps == null) || !(q.rev > 0) || !(ly.rev > 0) || q.op == null || ly.op == null || q.net == null || ly.net == null) return null;
  const growth = (a, b) => ((a - b) / Math.max(Math.abs(b), ly.rev * 0.02)) * 100;
  const gm = x => (x.gross != null ? (x.gross / x.rev) * 100 : null);
  return { season: last, qOp: q.op, ttmOp: sum(four.map(x => x.op)), ttmEps: sum(four.map(x => x.eps)), qEps: q.eps, qEpsLy: ly.eps, opGrowth: growth(q.op, ly.op), netGrowth: growth(q.net, ly.net), gm: gm(q), gmChange: gm(q) != null && gm(ly) != null ? gm(q) - gm(ly) : null };
}

// 月營收特徵：近 3 個月合計年增、相對前 3 個月的加速度。series 由舊到新：{month, rev, lastYear, yoy}
function revFeatures(series) {
  const s = (series || []).slice(-6);
  if (s.length < 6 || s.some(x => x.rev == null || !(x.lastYear > 0))) return null;
  const yoy = a => (sum(a.map(x => x.rev)) / sum(a.map(x => x.lastYear)) - 1) * 100;
  const each = s.map(x => (x.rev / x.lastYear - 1) * 100);
  const a = yoy(s.slice(3)), b = yoy(s.slice(0, 3));
  return { month: s[5].month, yoy: each[5], yoy3: a, accel: a - b, positive3: each.slice(3).every(x => x > 0), negative2: each.slice(4).every(x => x <= 0) };
}

// 股價特徵：closes 為還原（或已扣除除權息缺口）收盤，由舊到新；turnover 為每日成交金額
function priceFeatures(closes, turnover) {
  const n = closes.length; if (n < 80) return null;
  const sma = end => avg(closes.slice(end - 60, end));
  const last = closes[n - 1], m60 = sma(n);
  let below = 0; while (below < 10 && n - below > 60 && closes[n - 1 - below] < sma(n - below)) below++;
  return { last, ret20: (last / closes[n - 21] - 1) * 100, ret60: (last / closes[n - 61] - 1) * 100, dist: (last / m60 - 1) * 100, rising: m60 > sma(n - 10), below, turnover: avg(turnover.slice(-20)) };
}

// 淘汰原因；null 表示通過
function reject(s) {
  if (RULES.excludeSectors.includes(s.sector)) return 'sector';
  if (!s.px) return 'price';
  if (!(s.px.turnover >= RULES.minTurnover)) return 'turnover';
  if (!s.rev || !s.fin) return 'data';
  if (s.restricted) return 'restricted';
  if (!(s.fin.ttmOp > 0) || !(s.fin.qOp > 0)) return 'loss';
  if (!s.rev.positive3) return 'revenue';
  if (s.pe == null || s.pe > RULES.maxPe) return 'hotPe';
  if (s.px.dist > RULES.maxDist) return 'hotDist';
  if (s.marginRatio != null && s.marginRatio < RULES.minMarginRatio) return 'margin';
  return null;
}

// 同一批股票內的百分位（0～100，同值取中間；缺值給 50 分）
function percentiles(values) {
  const v = values.filter(x => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  const lower = x => { let lo = 0, hi = v.length; while (lo < hi) { const m = (lo + hi) >> 1; if (v[m] < x) lo = m + 1; else hi = m; } return lo; };
  const upper = x => { let lo = 0, hi = v.length; while (lo < hi) { const m = (lo + hi) >> 1; if (v[m] <= x) lo = m + 1; else hi = m; } return lo; };
  return values.map(x => (x == null || !Number.isFinite(x) || v.length < 2 ? 50 : ((lower(x) + upper(x) - 1) / 2 / (v.length - 1)) * 100));
}
const PARTS = {
  growth: [['rev.yoy3', 30], ['rev.accel', 20], ['fin.opGrowth', 20], ['fin.netGrowth', 15], ['fin.gmChange', 15]],
  momentum: [['px.ret20', 25], ['px.ret60', 25], ['sector20', 25], ['sector60', 25]],
  inst: [['instAll', 50], ['instTrust', 50]],
  value: [['peSector', -50], ['pePct', -50]],
};
const at = (o, p) => p.split('.').reduce((x, k) => x?.[k], o) ?? null;

// stocks：[{code, sector, rev, fin, px, pe, pePct, instAll, instTrust, restricted, marginRatio}]
// 回傳依總分排序的合格股票與各淘汰原因檔數。族群強弱用全體股票計算，不只合格股票。
function rank(stocks, weights = WEIGHTS) {
  const bySector = new Map();
  for (const s of stocks) if (s.px) { if (!bySector.has(s.sector)) bySector.set(s.sector, []); bySector.get(s.sector).push(s); }
  const sec = new Map([...bySector].map(([k, m]) => { const pe = m.map(x => x.pe).filter(x => x > 0).sort((a, b) => a - b); return [k, { r20: avg(m.map(x => x.px.ret20)), r60: avg(m.map(x => x.px.ret60)), pe: pe.length >= 5 ? pe[Math.floor(pe.length / 2)] : null }]; }));
  const rejected = Object.fromEntries(Object.keys(FILTERS).map(k => [k, 0]));
  const ok = [];
  for (const s of stocks) {
    const why = reject(s);
    if (why) { rejected[why]++; continue; }
    const g = sec.get(s.sector);
    ok.push({ ...s, sector20: g.r20, sector60: g.r60, peSector: g.pe ? s.pe / g.pe : null });
  }
  const scores = ok.map(() => ({}));
  for (const [name, parts] of Object.entries(PARTS)) {
    const cols = parts.map(([p, w]) => [percentiles(ok.map(s => at(s, p))), w]);
    ok.forEach((_, i) => { scores[i][name] = sum(cols.map(([c, w]) => (w > 0 ? c[i] * w : (100 - c[i]) * -w))) / 100; });
  }
  ok.forEach((s, i) => { // 技術位置：站上季線、季線向上各得分，離季線 15% 內滿分、35% 歸零
    const d = s.px.dist;
    scores[i].tech = d < 0 ? 0 : (s.px.rising ? 50 : 0) + 50 * (1 - Math.min(1, Math.max(0, (d - RULES.entryDist) / (RULES.maxDist - RULES.entryDist))));
  });
  const tw = sum(Object.values(weights));
  const rows = ok.map((s, i) => ({ ...s, scores: scores[i], score: sum(Object.entries(weights).map(([k, w]) => scores[i][k] * w)) / tw }));
  rows.sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
  rows.forEach((r, i) => { r.rank = i + 1; });
  return { rows, rejected };
}

// 已在名單的股票只因「條件真的變壞」離開；漲多（離季線遠、本益比升高）或暫時處置不算，否則會把漲最多的先賣掉
const BROKEN = ['loss', 'data', 'price'];
const EXITS = { revenue: '營收連兩個月年增轉負', ma: `連續 ${RULES.belowDays} 天收在季線下`, rank: `排名跌出前 ${RULES.keepRank} 名`, broken: '本業轉虧、停止交易或資料中斷' };
// 名單進出：members 為目前名單代號；all 為全部股票（查出場條件用）。marketOk=false（大盤在季線下）時不加新股票
function rebalance(members, rows, all, { marketOk = true } = {}) {
  const byRank = new Map(rows.map(r => [r.code, r])), info = new Map(all.map(s => [s.code, s]));
  const removed = [], keep = [];
  for (const c of members) {
    const s = info.get(c), r = byRank.get(c);
    const why = s?.rev?.negative2 ? 'revenue' : s?.px?.below >= RULES.belowDays ? 'ma' : !s || BROKEN.includes(reject(s)) ? 'broken' : r && r.rank > RULES.keepRank ? 'rank' : null;
    if (why) removed.push({ code: c, why }); else keep.push(c);
  }
  const added = [], count = {};
  for (const c of keep) { const k = info.get(c).sector; count[k] = (count[k] || 0) + 1; }
  if (marketOk) for (const r of rows.slice(0, RULES.enterRank)) {
    if (keep.length + added.length >= RULES.size) break;
    if (keep.includes(r.code) || removed.some(x => x.code === r.code) || r.px.dist <= 0 || (count[r.sector] || 0) >= RULES.maxPerSector) continue;
    count[r.sector] = (count[r.sector] || 0) + 1; added.push(r.code);
  }
  return { members: [...keep, ...added], added, removed };
}
// 進場位置：站上季線、季線向上，而且離季線不超過 15%
const entryReady = s => !!s.px && s.px.dist > 0 && s.px.dist <= RULES.entryDist && s.px.rising;

module.exports = { WEIGHTS, RULES, FILTERS, EXITS, seasonShift, singleQuarter, finFeatures, revFeatures, priceFeatures, reject, percentiles, rank, rebalance, entryReady };
