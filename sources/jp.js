'use strict';
// 日股：東證 Prime / Standard / Growth 內國普通股。名單來自 JPX 月更 xlsx；報價與歷史來自 Yahoo（延遲約 20 分）。
const { request, mapLimit } = require('../lib/http');
const store = require('../lib/store');
const { readSheet } = require('../lib/xlsx');
const { pct, avg } = require('../lib/num');
const time = require('../lib/time');
const yahoo = require('./yahoo');

const SECTOR_ZH = { '水産・農林業': '水產／農林', '鉱業': '礦業', '建設業': '營建', '食料品': '食品', '繊維製品': '紡織', 'パルプ・紙': '紙漿／造紙', '化学': '化學', '医薬品': '醫藥', '石油・石炭製品': '石油／煤製品', 'ゴム製品': '橡膠', 'ガラス・土石製品': '玻璃／土石', '鉄鋼': '鋼鐵', '非鉄金属': '非鐵金屬', '金属製品': '金屬製品', '機械': '機械', '電気機器': '電機／電子', '輸送用機器': '運輸設備', '精密機器': '精密儀器', 'その他製品': '其他製品', '電気・ガス業': '電力／瓦斯', '陸運業': '陸運', '海運業': '海運', '空運業': '航空', '倉庫・運輸関連業': '倉儲／運輸服務', '情報・通信業': '資訊／通訊', '卸売業': '批發', '小売業': '零售', '銀行業': '銀行', '証券、商品先物取引業': '證券／期貨', '保険業': '保險', 'その他金融業': '其他金融', '不動産業': '不動產', 'サービス業': '服務' };
const MARKETS = { 'プライム（内国株式）': 'prime', 'スタンダード（内国株式）': 'standard', 'グロース（内国株式）': 'growth' };
const JPX_PAGE = 'https://www.jpx.co.jp/markets/statistics-equities/misc/01.html';

function parseJpx(rows) {
  const h = rows[0];
  const i = k => h.indexOf(k);
  return rows.slice(1).filter(r => MARKETS[r[i('市場・商品区分')]]).map(r => ({
    code: String(r[i('コード')]), name: r[i('銘柄名')], market: MARKETS[r[i('市場・商品区分')]],
    industryCode: r[i('33業種コード')], industry: SECTOR_ZH[r[i('33業種区分')]] || r[i('33業種区分')], date: r[i('日付')],
  }));
}

async function updateUniverse() {
  const html = await request(JPX_PAGE, { as: 'text' });
  const href = (html.match(/href="([^"]*data_j\.xlsx?)"/) || [])[1];
  if (!href) throw new Error('JPX 名單連結未找到');
  const buf = await request(new URL(href, JPX_PAGE).href, { as: 'buffer' });
  const stocks = parseJpx(readSheet(buf));
  if (stocks.length < 3000) throw new Error(`日股名單筆數異常：${stocks.length}`);
  const counts = { prime: 0, standard: 0, growth: 0 };
  for (const s of stocks) counts[s.market]++;
  const u = { date: time.isoFromCompact(String(stocks[0].date)), stocks, counts, total: stocks.length };
  store.set('jp/universe', u);
  return u;
}

// 歷史：每檔一次 Yahoo 日線（3 個月），收盤後更新一次
async function updateHistory({ concurrency = 4 } = {}) {
  const u = store.get('jp/universe');
  if (!u) throw new Error('日股名單尚未建立');
  const prev = store.get('jp/history', { stocks: {} });
  const results = await mapLimit(u.stocks, concurrency, async s => {
    const c = await yahoo.chart(`${s.code}.T`, { range: '6mo', interval: '1d' });
    return [s.code, (c?.bars || []).map(b => [b.t, b.c, b.v, b.h])];
  });
  const stocks = { ...prev.stocks };
  let ok = 0, fail = 0;
  for (const r of results) { if (r?.error || !r) { fail++; continue; } stocks[r[0]] = r[1]; ok++; }
  if (ok < u.stocks.length * 0.5) throw new Error(`日股歷史成功筆數不足：${ok}`);
  const h = { fetchedAt: new Date().toISOString(), stocks, ok, fail };
  store.set('jp/history', h);
  return { ok, fail };
}

function computeDaily(u, hist, { todayIso } = {}) {
  return u.stocks.map(s => {
    let bars = hist?.stocks?.[s.code] || [];
    // 盤中時排除今日未完成的日K
    if (todayIso) bars = bars.filter(b => new Date(b[0]).toISOString().slice(0, 10) < todayIso);
    const H = bars.length;
    const close = i => (H > i ? bars[H - 1 - i][1] : null);
    const last = close(0);
    const vols = bars.slice(-20).map(b => b[2]).filter(v => v != null);
    const volsPrev = bars.slice(-21, -1).map(b => b[2]).filter(v => v != null);
    const highs20 = bars.slice(-21, -1).map(b => b[3]).filter(v => v != null);
    const highs60 = bars.slice(-61, -1).map(b => b[3]).filter(v => v != null);
    const closes = bars.map(b => b[1]).filter(v => v != null);
    const sma = n => (closes.length >= n ? avg(closes.slice(-n)) : null);
    return { ...s, sector: s.industry, sma5: sma(5), sma20: sma(20), sma60: sma(60), high60: highs60.length ? Math.max(...highs60) : null, lastClose: last, returns: { 1: pct(last, close(1)), 5: pct(last, close(5)), 20: pct(last, close(20)), 60: pct(last, close(60)) }, avgVolume20: avg(vols), lastVolume: H ? bars[H - 1][2] : null, avgVolume20Prev: avg(volsPrev), high20: highs20.length ? Math.max(...highs20) : null, historyDate: H ? new Date(bars[H - 1][0]).toISOString().slice(0, 10) : null };
  });
}

async function updateLive() {
  const u = store.get('jp/universe');
  if (!u) throw new Error('日股名單尚未建立');
  const { quotes, errors } = await yahoo.spark([...u.stocks.map(s => `${s.code}.T`), '^N225', '998405.T'], { range: '1d', interval: '5m', concurrency: 3 });
  const out = [], missing = [];
  for (const s of u.stocks) {
    const q = quotes[`${s.code}.T`];
    if (!q || q.price == null) { missing.push(s.code); continue; }
    out.push({ code: s.code, price: q.price, previousClose: q.previousClose, volume: q.volume, high: q.high, low: q.low, marketTime: q.marketTime });
  }
  if (out.length < u.stocks.length * 0.5) throw new Error(`日股報價筆數不足：${out.length}`);
  const idx = k => quotes[k] ? { close: quotes[k].price, previousClose: quotes[k].previousClose, change: pct(quotes[k].price, quotes[k].previousClose), marketTime: quotes[k].marketTime } : null;
  const live = { source: 'YAHOO_JP', delayMinutes: 20, sourceTimeFrame: '5m', fetchedAt: new Date().toISOString(), sourceTime: out.map(q => q.marketTime).filter(Boolean).sort().at(-1), quotes: out, missingCodes: missing, indices: { n225: idx('^N225'), topix: idx('998405.T') }, batchErrors: errors.length };
  store.set('jp/live', live);
  return live;
}

module.exports = { SECTOR_ZH, parseJpx, updateUniverse, updateHistory, computeDaily, updateLive };
