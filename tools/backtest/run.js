'use strict';
// 成長股名單回測。用法：node tools/backtest/run.js <快取目錄> <state 分支目錄> [輸出 json] [--publish]
// 每月 16 日起第一個交易日收盤後計分（前一月營收法定 10 日前公布；財報依法定期限次日起才使用），隔一交易日收盤價成交。
const fs = require('fs');
const path = require('path');
const G = require('../../lib/growth-score');
const { avg } = require('../../lib/num');
const [CACHE, STATE, OUT] = process.argv.slice(2).filter(a => a !== '--publish');
const PUBLISH = process.argv.includes('--publish'); // 寫入 seed/growth-backtest.json，網站頁面會顯示
const read = k => { try { return JSON.parse(fs.readFileSync(path.join(CACHE, k + '.json'))); } catch { return null; } };
const START = process.env.START || '2021-01'; // 最早訊號月份
const COST = { buy: 0.001425 + 0.001, sell: 0.001425 + 0.003 + 0.001 }; // 手續費未打折、證交稅、單邊滑價 0.1%
const H = { '3 個月': 63, '6 個月': 126 };

const uni = JSON.parse(fs.readFileSync(path.join(STATE, 'tw/universe.json'))).stocks;
const twii = read('px/_TWII'), days = twii.map(b => b[0]), dayIx = new Map(days.map((d, i) => [d, i]));
const align = bars => { // 對齊交易日；停牌日沿用前一收盤、成交量 0；上市前為 null
  const adj = new Float64Array(days.length).fill(NaN), raw = new Float64Array(days.length).fill(NaN), vol = new Float64Array(days.length), real = new Int32Array(days.length).fill(-1);
  for (const [d, c, a, v] of bars) { const i = dayIx.get(d); if (i != null) { raw[i] = c; adj[i] = a; vol[i] = v || 0; real[i] = i; } }
  for (let i = 1; i < days.length; i++) if (real[i] < 0 && real[i - 1] >= 0) { raw[i] = raw[i - 1]; adj[i] = adj[i - 1]; real[i] = real[i - 1]; }
  return { adj, raw, vol, real };
};
const px = new Map(); for (const s of uni) { const b = read(`px/${s.code}${s.market === 'tse' ? '.TW' : '.TWO'}`); if (b?.length) px.set(s.code, align(b)); }
const etf = align(read('px/0050.TW')), idx = align(twii);
const revCache = {}, finCache = {}, instCache = {};
const both = (dir, k, a, b) => ({ ...(read(`${dir}/${k}-${b}`) || {}), ...(read(`${dir}/${k}-${a}`) || {}) });
const revOf = m => (revCache[m] ||= both('rev', m, 'sii', 'otc'));
const finOf = s => (finCache[s] ||= both('fin', s, 'sii', 'otc'));
const instOf = d => (instCache[d] ||= read(`inst/${d}-tse`) && read(`inst/${d}-otc`) ? both('inst', d, 'tse', 'otc') : {}); // 兩個市場都有才用，否則會偏袒其中一邊
const shiftM = (ym, n) => { const [y, m] = ym.split('-').map(Number); const t = y * 12 + m - 1 + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };
function lastSeason(d) { const y = +d.slice(0, 4), md = d.slice(5); return md >= '11-15' ? `${y}Q3` : md >= '08-15' ? `${y}Q2` : md >= '05-16' ? `${y}Q1` : md >= '04-01' ? `${y - 1}Q4` : `${y - 1}Q3`; }

const signals = []; for (let m = START; m <= '2026-12'; m = shiftM(m, 1)) { const i = days.findIndex(d => d >= m + '-16'); if (i > 0) signals.push(i); }
const finMemo = {}; // season -> code -> features
const finAt = (season, code) => { const M = (finMemo[season] ||= {}); if (!(code in M)) { const cum = {}; for (let n = 0; n >= -8; n--) { const s = G.seasonShift(season, n), v = finOf(s)[code]; if (v) cum[s] = v; } M[code] = cum[season] ? G.finFeatures(cum) : null; } return M[code]; };
const peHist = new Map();
let noPrice = [];
function snapshot(i) {
  const d = days[i], pm = shiftM(d.slice(0, 7), -1), season = lastSeason(d);
  const months = [5, 4, 3, 2, 1, 0].map(n => shiftM(pm, -n)), inst = []; for (let j = i - 9; j <= i; j++) inst.push(instOf(days[j]));
  const instOk = inst.filter(x => Object.keys(x).length).length >= 8;
  const known = Object.keys(revOf(pm)); noPrice.push([d, known.length, known.filter(c => !px.has(c) || Number.isNaN(px.get(c).adj[i])).length]);
  return uni.map(s => {
    const p = px.get(s.code), o = { code: s.code, name: s.name, sector: s.industry, px: null, rev: null, fin: null, pe: null };
    if (!p || p.real[i] < i - 5) return o;
    let a = i; while (a > 0 && i - a < 129 && !Number.isNaN(p.adj[a - 1])) a--;
    const cl = Array.from(p.adj.subarray(a, i + 1)), to = []; for (let j = i - 19; j <= i; j++) to.push(p.raw[j] * p.vol[j]);
    o.px = G.priceFeatures(cl, to);
    o.rev = G.revFeatures(months.map(m => { const r = revOf(m)[s.code]; return r && { month: m, ...r }; }).filter(Boolean));
    o.fin = finAt(season, s.code);
    if (o.fin?.ttmEps > 0) o.pe = p.raw[i] / o.fin.ttmEps;
    const h = peHist.get(s.code) || []; peHist.set(s.code, h);
    const past = h.slice(-24); if (o.pe && past.length >= 12) o.pePct = past.filter(x => x < o.pe).length / past.length * 100;
    if (o.pe) h.push(o.pe);
    let v = 0, f = 0, t = 0; for (let j = 0; j < 10; j++) { const r = inst[j][s.code]; if (r) { f += r[0]; t += r[1]; } v += p.vol[i - 9 + j] / 1000; }
    if (instOk && v > 0) { o.instAll = (f + t) / v; o.instTrust = t / v; }
    return o;
  });
}
const maOk = i => { let s = 0; for (let j = i - 59; j <= i; j++) s += idx.adj[j]; return idx.adj[i] >= s / 60; };
const fwd = (p, i, n) => (i + 1 + n < days.length ? (p.adj[i + 1 + n] / p.adj[i + 1] - 1) * 100 : null);

const snaps = signals.map(i => ({ i, date: days[i], ok: maOk(i), all: snapshot(i) }));
const VARIANTS = { '成長 50／動能 25／法人 10／技術 10／估值 5（採用）': G.WEIGHTS, '原提案 35／25／15／10／15': { growth: 35, momentum: 25, inst: 15, tech: 10, value: 15 }, '只看成長': { growth: 1 }, '只看動能': { momentum: 1 }, '只看法人': { inst: 1 }, '只看估值': { value: 1 }, '只看技術位置': { tech: 1 } };
const med = a => { const v = [...a].sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : null; };

function forward(weights) {
  const out = {};
  for (const [name, n] of Object.entries(H)) {
    const rows = [];
    for (const s of snaps) {
      if (s.i + 1 + n >= days.length) continue;
      const { rows: r } = G.rank(s.all, weights); if (r.length < 40) continue;
      const f = c => fwd(px.get(c), s.i, n), top = G.rebalance([], r, s.all).added.map(f), rs = r.map(x => f(x.code));
      const liq = s.all.filter(x => x.px?.turnover >= G.RULES.minTurnover).map(x => f(x.code));
      // 名次與後續報酬的等級相關（IC）
      const a = G.percentiles(r.map(x => x.score)), b = G.percentiles(rs), ma = avg(a), mb = avg(b);
      const ic = a.reduce((t, x, k) => t + (x - ma) * (b[k] - mb), 0) / Math.sqrt(a.reduce((t, x) => t + (x - ma) ** 2, 0) * b.reduce((t, x) => t + (x - mb) ** 2, 0));
      rows.push({ date: s.date, ok: s.ok, n: top.length, top: avg(top), topMed: med(top), win: top.filter(x => x > 0).length / top.length * 100, eligible: avg(rs), nElig: r.length, liquid: avg(liq), etf: fwd(etf, s.i, n), ic });
    }
    const m = k => avg(rows.map(x => x[k])), beat = k => rows.filter(x => x.top > x[k]).length / rows.length * 100;
    const years = {}; for (const y of new Set(rows.map(x => x.date.slice(0, 4)))) { const q = rows.filter(x => x.date.startsWith(y)); years[y] = { months: q.length, top: avg(q.map(x => x.top)), liquid: avg(q.map(x => x.liquid)), etf: avg(q.map(x => x.etf)) }; }
    out[name] = { months: rows.length, from: rows[0]?.date, to: rows.at(-1)?.date, top: m('top'), topMed: m('topMed'), win: m('win'), eligible: m('eligible'), liquid: m('liquid'), etf: m('etf'), beatEtf: beat('etf'), beatLiquid: beat('liquid'), ic: m('ic'), worst: Math.min(...rows.map(x => x.top)), years, rows };
  }
  return out;
}

// 投資組合模擬：每格 5% 等權；每月依進出規則換股；期間每天檢查「連 3 天收在季線下」，隔日收盤賣出，空出的現金留到下個月
function simulate(weights, { gate = true, start = snaps[0].i } = {}) {
  let cash = 1, pos = new Map(), curve = [], trades = [], turnover = 0;
  const value = i => cash + [...pos.values()].reduce((s, p) => s + p.sh * p.p.adj[i], 0);
  const sell = (c, i, why) => { const p = pos.get(c); cash += p.sh * p.p.adj[i] * (1 - COST.sell); trades.push({ code: c, days: i - p.i, ret: (p.p.adj[i] * (1 - COST.sell) / (p.cost * (1 + COST.buy)) - 1) * 100, why, in: days[p.i], out: days[i] }); pos.delete(c); };
  const sig = new Map(snaps.map(s => [s.i, s]));
  let plan = null, stops = [];
  for (let i = start; i < days.length; i++) {
    for (const c of stops) if (pos.has(c)) sell(c, i, 'ma'); stops = [];
    if (plan) { const v = value(i); for (const x of plan.removed) if (pos.has(x.code)) sell(x.code, i, x.why); for (const c of plan.added) { const p = px.get(c), amt = Math.min(v / G.RULES.size, cash / (1 + COST.buy)); if (amt < v * 0.01) continue; cash -= amt * (1 + COST.buy); turnover += amt / v; pos.set(c, { p, sh: amt / p.adj[i], cost: p.adj[i], i }); } plan = null; }
    curve.push([days[i], value(i), pos.size]);
    const s = sig.get(i);
    if (s) plan = G.rebalance([...pos.keys()], G.rank(s.all, weights).rows, s.all, { marketOk: !gate || s.ok });
    else for (const [c, p] of pos) { let b = 0; while (b < G.RULES.belowDays) { let t = 0; for (let j = i - b - 59; j <= i - b; j++) t += p.p.adj[j]; if (p.p.adj[i - b] < t / 60) b++; else break; } if (b >= G.RULES.belowDays) stops.push(c); }
  }
  return { ...perf(curve.map(x => x[1]), curve.map(x => x[0])), trades: trades.length, win: trades.filter(t => t.ret > 0).length / trades.length * 100, avgWin: avg(trades.filter(t => t.ret > 0).map(t => t.ret)), avgLoss: avg(trades.filter(t => t.ret <= 0).map(t => t.ret)), holdDays: med(trades.map(t => t.days)), avgPos: avg(curve.map(x => x[2])), turnoverPerYear: turnover / (curve.length / 245), curve, tradeList: trades };
}
function perf(v, d) {
  const yrs = (Date.parse(d.at(-1)) - Date.parse(d[0])) / 31557600000; let pk = 0, dd = 0; for (const x of v) { pk = Math.max(pk, x); dd = Math.min(dd, x / pk - 1); }
  const r = v.slice(1).map((x, i) => x / v[i] - 1), m = avg(r), sd = Math.sqrt(avg(r.map(x => (x - m) ** 2)));
  const years = {}; for (let i = 0; i < v.length; i++) { const y = d[i].slice(0, 4); (years[y] ||= { a: i ? v[i - 1] : v[0] }).b = v[i]; }
  return { from: d[0], to: d.at(-1), total: (v.at(-1) / v[0] - 1) * 100, cagr: ((v.at(-1) / v[0]) ** (1 / yrs) - 1) * 100, maxDrawdown: dd * 100, sharpe: m / sd * Math.sqrt(245), years: Object.fromEntries(Object.entries(years).map(([y, x]) => [y, (x.b / x.a - 1) * 100])) };
}

const result = { generated: days.at(-1), signals: snaps.length, variants: {}, sims: {} };
for (const [k, w] of Object.entries(VARIANTS)) result.variants[k] = forward(w);
result.sims['採用權重＋大盤開關'] = simulate(G.WEIGHTS); result.sims['採用權重、不看大盤'] = simulate(G.WEIGHTS, { gate: false }); result.sims['原提案權重＋大盤開關'] = simulate(VARIANTS['原提案 35／25／15／10／15']);
const s0 = snaps[0].i; result.sims['0050（含息）'] = perf(Array.from(etf.adj.subarray(s0)), days.slice(s0));
{ // 同樣流動性門檻的全部股票每月等權（不計成本）
  let v = 1; const c = [], ds = []; for (let k = 0; k < snaps.length; k++) { const a = snaps[k].i + 1, b = k + 1 < snaps.length ? snaps[k + 1].i + 1 : days.length - 1; const L = snaps[k].all.filter(x => x.px?.turnover >= G.RULES.minTurnover).map(x => px.get(x.code)); const base = v; for (let j = a; j < b; j++) { v = base * avg(L.map(p => p.adj[j] / p.adj[a])); c.push(v); ds.push(days[j]); } v = base * avg(L.map(p => p.adj[b] / p.adj[a])); }
  result.sims['成交金額達標全部股票等權（不計成本）'] = perf(c, ds); }
result.missing = noPrice;
result.latest = G.rebalance([], G.rank(snaps.at(-1).all).rows, snaps.at(-1).all).added;
if (OUT) fs.writeFileSync(OUT, JSON.stringify(result));
const f1 = x => (x == null ? '—' : x.toFixed(1));
for (const [k, v] of Object.entries(result.variants)) for (const [h, r] of Object.entries(v)) console.log(k, h, `月數${r.months} 名單${f1(r.top)} 中位${f1(r.topMed)} 上漲比例${f1(r.win)} 合格${f1(r.eligible)} 流動${f1(r.liquid)} 0050 ${f1(r.etf)} 勝0050 ${f1(r.beatEtf)}% 勝全體 ${f1(r.beatLiquid)}% IC ${r.ic?.toFixed(3)} 最差${f1(r.worst)}`);
for (const [k, r] of Object.entries(result.sims)) console.log(k, `年化${f1(r.cagr)} 回撤${f1(r.maxDrawdown)} 夏普${r.sharpe.toFixed(2)} 交易${r.trades ?? '—'} 勝率${f1(r.win)} 持有${r.holdDays ?? '—'}日 平均檔數${f1(r.avgPos)} 換手${f1(r.turnoverPerYear)}`, JSON.stringify(Object.fromEntries(Object.entries(r.years).map(([y, v]) => [y, +v.toFixed(1)]))));
console.log('缺股價公司（已下市等）', JSON.stringify(noPrice.filter((_, i) => i % 12 === 0)));

if (PUBLISH) {
  const r2 = x => Math.round(x * 100) / 100, main = '採用權重＋大盤開關', S = result.sims[main], E = result.sims['0050（含息）'];
  const V = result.variants[Object.keys(VARIANTS)[0]], miss = noPrice.map(x => x[2] / x[1] * 100);
  const names = { [main]: '成長股名單', '0050（含息）': '0050（含息，買進不動）', '成交金額達標全部股票等權（不計成本）': '全部股票平均買（成交金額達標、未扣成本）' };
  const instMonths = snaps.filter(s => s.all.some(x => x.instAll != null)).length;
  fs.writeFileSync(path.join(__dirname, '..', '..', 'seed', 'growth-backtest.json'), JSON.stringify({
    period: `${S.from.slice(0, 7).replace('-', '/')} 到 ${S.to.slice(0, 7).replace('-', '/')}，每月選一次，只用當時已公布的月營收與財報`,
    summary: `照規則買賣年化 ${S.cagr.toFixed(1)}%，同期 0050 為 ${E.cagr.toFixed(1)}%；最大跌幅 ${S.maxDrawdown.toFixed(1)}%，0050 為 ${E.maxDrawdown.toFixed(1)}%。輸給 0050 的年份：${Object.keys(S.years).filter(y => S.years[y] < E.years[y]).join('、') || '無'}。共 ${S.trades} 筆交易，只有 ${S.win.toFixed(0)}% 賺錢，獲利集中在少數大漲的股票。`,
    horizons: Object.entries(V).map(([name, h]) => ({ name, ...Object.fromEntries(['top', 'etf', 'liquid', 'beatEtf', 'win', 'worst'].map(k => [k, r2(h[k])])) })),
    years: Object.keys(S.years), sims: Object.entries(names).map(([k, name]) => { const x = result.sims[k]; return { name, cagr: r2(x.cagr), maxDrawdown: r2(x.maxDrawdown), sharpe: r2(x.sharpe), years: Object.fromEntries(Object.entries(x.years).map(([y, v]) => [y, r2(v)])) }; }),
    limits: [
      `股價來源沒有已下市公司，每月約 ${avg(miss).toFixed(1)}% 的公司缺股價（最多 ${Math.max(...miss).toFixed(1)}%），結果會偏樂觀。`,
      '總分高低和後續報酬的關聯很弱，名單適合當研究起點，不適合照單全收。',
      '剔除規則曾為了符合 3 個月以上的投資期放寬一次，依據是持有天數，不是報酬。',
      '回測每月換股一次，網站每晚更新，實際進出會更頻繁，成本也會更高。',
      instMonths > snaps.length / 2 ? `法人買賣超有 ${instMonths}／${snaps.length} 個月的完整資料，其餘月份這項給中間分數。` : '法人買賣超（權重 10%）沒有足夠的歷史資料，回測中這項給中間分數，等於沒有驗證。',
      '處置股、變更交易與融資維持率沒有歷史資料，回測沒有套用這三個淘汰條件。',
      '財報與月營收用現在查得到的版本，公司事後更正過的數字會跟當時不同；產業分類也用現在的。',
      '成本以手續費 0.1425%、證交稅 0.3%、單邊滑價 0.1% 計算。各月的 3、6 個月報酬期間互相重疊，不能當成獨立樣本。',
      '過去表現不代表未來，單一段行情的結果也可能只是剛好。',
    ],
  }));
}
