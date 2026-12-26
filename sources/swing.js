'use strict';
// 波段選股：抓大盤指數與板塊 ETF 日線，並把三市場的公開資料整理成檢核用特徵。
// 規則與評分在 public/swing-core.js（瀏覽器與測試共用）；個人評分與資金只存在使用者的瀏覽器。
const store = require('../lib/store');
const { avg, round, pct } = require('../lib/num');
const { mapLimit } = require('../lib/http');
const G = require('../lib/growth-score');
const yahoo = require('./yahoo');
const tw = require('./tw');
const growth = require('./growth');
const fund = require('./fundamentals');
const inst = require('./inst');
const { WATCHLIST } = require('./us');

const INDEX = {
  JP: [['n225', '日經 225', '^N225'], ['topix', 'TOPIX（1306 ETF）', '1306.T'], ['usdjpy', '美元兌日圓', 'JPY=X']],
  US: [['spx', 'S&P 500', '^GSPC'], ['qqq', 'QQQ', 'QQQ'], ['sox', '費城半導體', '^SOX']],
};
// 美股觀察名單六族群對應的板塊 ETF
const ETFS = { '能源／油氣': 'XLE', '零售／消費': 'XRT', '軟體': 'IGV', '醫藥醫療': 'XLV', '資安': 'CIBR', '生技製藥': 'XBI' };
const isoDay = t => new Date(t + 2 * 36e5).toISOString().slice(0, 10); // 加 2 小時：匯率日線以倫敦零點為界，夏令時間會落在前一天 23:00 UTC

async function updateIndex(market) {
  const syms = [...INDEX[market].map(x => x[2]), ...(market === 'US' ? Object.values(ETFS) : [])];
  const res = await mapLimit(syms, 3, async sym => ({ sym, c: await yahoo.chart(sym, { range: '6mo', interval: '1d' }) }));
  const key = `index/swing-${market.toLowerCase()}`, series = { ...(store.get(key)?.series || {}) }, missing = [];
  syms.forEach((sym, i) => { const b = res[i]?.c?.bars || []; if (b.length >= 70) series[sym] = b.map(x => [isoDay(x.t), x.c]); else missing.push(sym); });
  if (missing.length === syms.length) throw new Error('指數與 ETF 日線全數失敗');
  if (missing.includes(INDEX[market][0][2])) throw new Error(`${INDEX[market][0][1]} 日線抓取失敗`);
  store.set(key, { fetchedAt: new Date().toISOString(), series });
  return { count: syms.length - missing.length, missing };
}

// bars：由舊到新 [{d, c, v, h}]，c 為連續（已處理除權息）收盤
function features(bars) {
  const n = bars.length; if (!n) return null;
  const c = bars.map(b => b.c), v = bars.map(b => b.v), last = c[n - 1];
  const ma = (k, end = n) => (end >= k ? avg(c.slice(end - k, end)) : null);
  const ret = k => (n > k ? pct(last, c[n - 1 - k]) : null);
  const volBase = i => (i >= 20 ? avg(v.slice(i - 20, i)) : null); // 前 20 日均量，不含當天
  const out = { p: last, d: bars[n - 1].d, m10: ma(10), m20: ma(20), m60: ma(60), m60p: ma(60, n - 10), r20: ret(20), r60: ret(60) };
  const base = volBase(n - 5); out.vr5 = base ? avg(v.slice(-5)) / base : null; // 近 5 日均量對更早 20 日均量
  for (let i = Math.max(20, n - 3); i < n; i++) { // 近 3 日帶量突破前 20 日高，記下被突破的價位
    const high = Math.max(...bars.slice(i - 20, i).map(b => b.h ?? b.c)), vb = volBase(i);
    if (c[i] > high && vb && v[i] / vb >= 1.5) out.bo = high;
  }
  for (let i = Math.max(20, n - 5); i < n; i++) { const vb = volBase(i); if (vb && v[i] / vb >= 2 && c[i] / c[i - 1] - 1 <= -0.05) out.dump = bars[i].d; }
  if (n > 20) {
    const up = [], down = [];
    for (let i = n - 20; i < n; i++) if (v[i] != null && c[i] !== c[i - 1]) (c[i] > c[i - 1] ? up : down).push(v[i]);
    if (up.length && down.length && avg(down)) out.uv = avg(up) / avg(down);
  }
  return out;
}
const compact = x => Object.fromEntries(Object.entries(x).filter(([, v]) => v != null && v !== false).map(([k, v]) => [k, typeof v === 'number' ? round(v, 2) : v]));

const median = a => { const v = a.filter(x => x != null).sort((x, y) => x - y); return v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : null; };
// 族群：20 日漲幅中位數排名；轉強＝站上月線且 20 日漲幅勝過大盤
function sectorsOf(stocks, ix) {
  const by = {};
  for (const x of Object.values(stocks)) if (x.r20 != null && x.m20) (by[x.s] ||= []).push(x);
  const rows = Object.entries(by).map(([name, m]) => ({ name, r20: median(m.map(x => x.r20)), strong: ix?.r20 == null ? 0 : m.filter(x => x.p > x.m20 && x.r20 > ix.r20).length })).sort((a, b) => b.r20 - a.r20);
  return ix?.r20 == null ? {} : Object.fromEntries(rows.map((r, i) => [r.name, { rank: i + 1, of: rows.length, r20: round(r.r20, 2), strong: r.strong }]));
}
const indexRow = (id, name, bars) => ({ id, name, ...compact(features(bars) || {}) });
const yahooIndex = m => { const s = store.get(`index/swing-${m.toLowerCase()}`)?.series || {}; return { index: INDEX[m].map(([id, name, sym]) => indexRow(id, name, (s[sym] || []).map(([d, c]) => ({ d, c })))), series: s }; };

function buildTW() {
  const uni = store.get('tw/universe'), hist = tw.loadHistory(130); if (!uni || !hist.length) return null;
  const dates = hist.map(d => d.date), ex = store.get('tw/exdiv', {}), fins = growth.finSeasons(), rev = fund.revenueStats(), td = fund.tdccStats(), is = inst.instStats(), restricted = store.get('tw/restricted', { stocks: {} }).stocks;
  const mk = store.list('margin/days').slice(-6).map(k => store.get(k)).filter(d => d?.twse && d?.tpex), m0 = mk[0], m1 = mk.length === 6 ? mk[5] : null;
  const stocks = {};
  for (const u of uni.stocks) {
    const raw = hist.map(d => d.tse[u.code] || d.otc[u.code] || null), from = raw.findIndex(b => b?.close != null);
    if (from < 0 || !raw.slice(-5).some(b => b?.close != null)) continue;
    const closes = growth.continuous(raw.map(b => b?.close ?? null), dates, ex[u.code]);
    const x = features(closes.map((c, i) => { const b = raw[from + i]; return { d: dates[from + i], c, v: b?.volume ?? 0, h: b?.high != null && b.close ? b.high * c / b.close : c }; }));
    const r = rev.stocks[u.code], fin = G.finFeatures(fins[u.code]), t = td.stocks[u.code], n = is.stocks[u.code], bk = u.market === 'otc' ? 'tpex' : 'twse';
    const a = m0?.[bk].stocks?.[u.code]?.balance, b = m1?.[bk].stocks?.[u.code]?.balance;
    delete x.uv;
    stocks[u.code] = { n: u.name, s: u.industry, ...compact({ ...x, yoy: r?.current ? r.yoy : null, hi: !!(r?.current && r.newHigh), rm: r?.current ? r.month : null, op: fin?.opGrowth, gm: fin?.gmChange, fq: fin?.season,
      t5: n?.t5, ts: n?.tS, mg: a >= 500 && b != null ? pct(b, a) : null, bp: t?.bigPct, bc: t?.bigChg1, rs: restricted?.[u.code] }) };
  }
  const otc = store.get('tw/otc-index', {});
  const index = [indexRow('twii', '加權指數', hist.filter(d => d.indices?.tse?.close).map(d => ({ d: d.date, c: d.indices.tse.close }))), indexRow('otc', '櫃買指數', Object.keys(otc).sort().filter(d => otc[d]?.close).map(d => ({ d, c: otc[d].close })))];
  return { market: 'TW', date: dates.at(-1), dates: { inst: is.date, margin: mk.at(-1)?.date || null, tdcc: td.date }, index, sectors: sectorsOf(stocks, index[0]), stocks };
}
const fromYahoo = b => (b || []).filter(x => x[1] != null).map(x => ({ d: isoDay(x[0]), c: x[1], v: x[2], h: x[3] }));
function buildJP() {
  const uni = store.get('jp/universe'), hist = store.get('jp/history'); if (!uni || !hist) return null;
  const { index } = yahooIndex('JP'), stocks = {};
  for (const u of uni.stocks) { const x = features(fromYahoo(hist.stocks[u.code])); if (x) { delete x.uv; stocks[u.code] = { n: u.name, s: u.industry, ...compact(x) }; } }
  return { market: 'JP', date: Object.values(stocks).map(x => x.d).sort().at(-1) || null, index, sectors: sectorsOf(stocks, index[0]), stocks };
}
function buildUS() {
  const daily = store.get('us/daily'); if (!daily) return null;
  const { index, series } = yahooIndex('US'), stocks = {};
  for (const w of WATCHLIST) { const x = features(fromYahoo(daily.history?.[w.code])); if (x) stocks[w.code] = { n: w.name, s: w.sector, ...compact(x) }; }
  const etfs = Object.fromEntries(Object.entries(ETFS).filter(([, sym]) => series[sym]).map(([s, sym]) => [s, indexRow(sym, sym, series[sym].map(([d, c]) => ({ d, c })))]));
  return { market: 'US', date: Object.values(stocks).map(x => x.d).sort().at(-1) || null, index, etfs, sectors: sectorsOf(stocks, index[0]), stocks };
}
function snapshot(market) {
  const d = { TW: buildTW, JP: buildJP, US: buildUS }[market]?.();
  return d ? { ready: true, ...d } : { ready: false, market, index: [], sectors: {}, stocks: {} };
}

module.exports = { INDEX, ETFS, updateIndex, features, sectorsOf, snapshot };
