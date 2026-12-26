'use strict';
// 波段選股：抓大盤指數與板塊 ETF 日線，並把三市場的公開資料整理成檢核用特徵。
// 規則與評分在 public/swing-core.js（瀏覽器與測試共用）；個人評分與資金只存在使用者的瀏覽器。
const store = require('../lib/store');
const { avg, round, pct } = require('../lib/num');
const { request, mapLimit } = require('../lib/http');
const SC = require('../public/swing-core');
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
// 美股族群對應的板塊 ETF：觀察名單六族群，加上 S&P 500 其他類股
const ETFS = { '能源／油氣': 'XLE', '零售／消費': 'XRT', '軟體': 'IGV', '醫藥醫療': 'XLV', '資安': 'CIBR', '生技製藥': 'XBI', '半導體': 'SMH', '科技硬體／服務': 'XLK', '通訊服務': 'XLC', '非必需消費': 'XLY', '必需消費': 'XLP', '金融': 'XLF', '工業': 'XLI', '原物料': 'XLB', '房地產': 'XLRE', '公用事業': 'XLU' };
const US_SECTOR = { Technology: '科技硬體／服務', 'Communication Services': '通訊服務', 'Consumer Cyclical': '非必需消費', 'Consumer Defensive': '必需消費', 'Financial Services': '金融', Industrials: '工業', 'Basic Materials': '原物料', 'Real Estate': '房地產', Utilities: '公用事業', Energy: '能源／油氣', Healthcare: '醫藥醫療' };
const usSector = (sector, industry = '') => (/^Semiconductor/.test(industry) ? '半導體' : /^Software/.test(industry) ? '軟體' : /^Biotech/.test(industry) ? '生技製藥' : US_SECTOR[sector] || null);
const FIN_TYPES = ['quarterlyOperatingRevenue', 'quarterlyGrossProfit', 'quarterlyOperatingIncome', 'quarterlyNetIncome'];
const FIN_MAX = 300, FIN_DAYS = 3; // 每次最多查的檔數；同一檔幾天內不重查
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
  out.tv = avg(bars.slice(-20).map(b => (b.c || 0) * (b.v || 0))); // 20 日平均成交金額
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

// 美股：S&P 500 成分股日線只算成特徵存檔（觀察名單 60 檔已有日線，不重抓）；類股分類查一次後永久沿用
async function scanUS() {
  const own = new Set(WATCHLIST.map(w => w.code)), list = (store.get('index/us-holdings')?.spx?.rows || []).filter(r => !own.has(r.code) && /^[A-Z][A-Z-]*$/.test(r.code));
  if (list.length < 300) throw new Error('S&P 500 成分股名單尚未建立');
  const info = { ...store.get('swing/us-info', {}) };
  await mapLimit(list.filter(r => !info[r.code]), 4, async r => {
    const j = await request(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(r.code)}&quotesCount=3&newsCount=0`);
    const q = (j.quotes || []).find(x => x.symbol === r.code), s = q && usSector(q.sector, q.industry);
    if (s) info[r.code] = [q.longname || q.shortname || r.name, s];
  });
  store.set('swing/us-info', info);
  const res = await mapLimit(list, 4, async r => features(fromYahoo((await yahoo.chart(r.code, { range: '6mo', interval: '1d' }))?.bars.map(b => [b.t, b.c, b.v, b.h])))), stocks = {};
  list.forEach((r, i) => { const x = res[i]; if (x && !x.error) stocks[r.code] = { n: info[r.code]?.[0] || r.name, s: info[r.code]?.[1] || '未分類', ...compact(x) }; });
  const count = Object.keys(stocks).length;
  if (count < list.length * 0.8) throw new Error(`S&P 500 日線成功筆數不足：${count}／${list.length}`);
  store.set('swing/us-stocks', { fetchedAt: new Date().toISOString(), stocks });
  return count;
}

// 最新一季對去年同季：{ d: 季底, rev, gp, op, ni }，每項為 [本季, 去年同季]
function parseFin(json) {
  const by = {};
  for (const r of json?.timeseries?.result || []) { const k = r.meta?.type?.[0]; by[k] = Object.fromEntries((r[k] || []).filter(x => x?.reportedValue?.raw != null).map(x => [x.asOfDate, x.reportedValue.raw])); }
  const ni = by.quarterlyNetIncome || {}, d = Object.keys(ni).sort().at(-1); if (!d) return null;
  const near = o => Object.keys(o).find(k => Math.abs((Date.parse(d) - Date.parse(k)) / 864e5 - 365) <= 10); // 美股會計季底每年差幾天
  const pair = k => { const o = by[k] || {}, p = near(o); return o[d] != null && p ? [o[d], o[p]] : null; };
  const out = { d, rev: pair(FIN_TYPES[0]), gp: pair(FIN_TYPES[1]), op: pair(FIN_TYPES[2]), ni: pair(FIN_TYPES[3]) };
  return out.ni ? out : null;
}
// 只查通過趨勢、強度與成交金額門檻的股票
async function updateFin(market) {
  const key = `swing/fin-${market.toLowerCase()}`, now = Date.now(), old = store.get(key, {}), age = v => (now - Date.parse(v.at)) / 864e5;
  const fin = Object.fromEntries(Object.entries(old).filter(([, v]) => age(v) < 60));
  const want = SC.eligible(market, snapshot(market)).slice(0, FIN_MAX).map(x => x.code).filter(c => !fin[c] || age(fin[c]) >= FIN_DAYS);
  const p2 = Math.floor(now / 1000), p1 = p2 - 600 * 86400;
  const res = await mapLimit(want, 4, async c => parseFin(await request(`https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(market === 'JP' ? c + '.T' : c)}?type=${FIN_TYPES}&period1=${p1}&period2=${p2}`)));
  let failed = 0; want.forEach((c, i) => { if (res[i]?.error) failed++; else fin[c] = { at: new Date(now).toISOString(), ...(res[i] || {}) }; });
  store.set(key, fin);
  if (want.length && failed === want.length) throw new Error('財報全數查詢失敗');
  return { queried: want.length, failed };
}
// 指數必須成功；選股範圍與財報失敗時沿用上次資料，並記在執行結果
async function update(market) {
  const out = { index: await updateIndex(market) }, attempt = async (k, fn) => { try { out[k] = await fn(); } catch (e) { out[k] = `失敗：${e.message}`; } };
  if (market === 'US') await attempt('scan', scanUS);
  await attempt('fin', () => updateFin(market));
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
  const fin = store.get('swing/fin-jp', {}); for (const c in stocks) if (fin[c]?.ni) stocks[c].fin = fin[c];
  return { market: 'JP', date: Object.values(stocks).map(x => x.d).sort().at(-1) || null, index, sectors: sectorsOf(stocks, index[0]), stocks };
}
function buildUS() {
  const daily = store.get('us/daily'); if (!daily) return null;
  const { index, series } = yahooIndex('US'), stocks = Object.fromEntries(Object.entries(store.get('swing/us-stocks')?.stocks || {}).map(([c, x]) => [c, { ...x }]));
  for (const w of WATCHLIST) { const x = features(fromYahoo(daily.history?.[w.code])); if (x) stocks[w.code] = { n: w.name, s: w.sector, ...compact(x) }; }
  const fin = store.get('swing/fin-us', {}); for (const c in stocks) if (fin[c]?.ni) stocks[c].fin = fin[c];
  const etfs = Object.fromEntries(Object.entries(ETFS).filter(([, sym]) => series[sym]).map(([s, sym]) => [s, indexRow(sym, sym, series[sym].map(([d, c]) => ({ d, c })))]));
  return { market: 'US', date: Object.values(stocks).map(x => x.d).sort().at(-1) || null, index, etfs, board: WATCHLIST.map(w => w.code), sectors: sectorsOf(stocks, index[0]), stocks };
}
function snapshot(market) {
  const d = { TW: buildTW, JP: buildJP, US: buildUS }[market]?.();
  return d ? { ready: true, ...d } : { ready: false, market, index: [], sectors: {}, stocks: {} };
}

module.exports = { INDEX, ETFS, updateIndex, update, parseFin, usSector, features, sectorsOf, snapshot };
