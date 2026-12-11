'use strict';
// 台股：上市（證交所）＋上櫃（櫃買）普通股。名單、股數、產業來自官方 OpenAPI；歷史收盤來自官方每日收盤行情；盤中延遲報價來自 Yahoo。
const { request } = require('../lib/http');
const store = require('../lib/store');
const { num, pct, avg } = require('../lib/num');
const time = require('../lib/time');
const yahoo = require('./yahoo');

const INDUSTRY = { '01': '水泥', '02': '食品', '03': '塑膠', '04': '紡織纖維', '05': '電機機械', '06': '電器電纜', '08': '玻璃陶瓷', '09': '造紙', '10': '鋼鐵', '11': '橡膠', '12': '汽車', '14': '建材營造', '15': '航運', '16': '觀光餐旅', '17': '金融保險', '18': '貿易百貨', '19': '綜合', '20': '其他', '21': '化學', '22': '生技醫療', '23': '油電燃氣', '24': '半導體', '25': '電腦及週邊設備', '26': '光電', '27': '通信網路', '28': '電子零組件', '29': '電子通路', '30': '資訊服務', '31': '其他電子', '32': '文化創意', '33': '農業科技', '34': '電子商務', '35': '綠能環保', '36': '數位雲端', '37': '運動休閒', '38': '居家生活' };

const isCommon = code => /^[1-9]\d{3}$/.test(code); // 四碼普通股；排除 ETF(00 開頭)、權證、特別股(尾碼字母)

function parseCompaniesTwse(rows) {
  return rows.filter(r => isCommon(r['公司代號']) && r['產業別'] !== '91').map(r => ({
    code: r['公司代號'], name: r['公司簡稱'], market: 'tse', industryCode: r['產業別'], industry: INDUSTRY[r['產業別']] || '其他',
    shares: num(r['已發行普通股數或TDR原股發行股數']), listed: r['上市日期'],
  }));
}
function parseCompaniesTpex(rows) {
  return rows.filter(r => isCommon(r.SecuritiesCompanyCode) && r.SecuritiesIndustryCode !== '91').map(r => ({
    code: r.SecuritiesCompanyCode, name: r.CompanyAbbreviation, market: 'otc', industryCode: r.SecuritiesIndustryCode, industry: INDUSTRY[r.SecuritiesIndustryCode] || '其他',
    shares: num(r.IssueShares), listed: r.DateOfListing,
  }));
}

async function updateUniverse() {
  const [a, b] = await Promise.all([
    request('https://openapi.twse.com.tw/v1/opendata/t187ap03_L'),
    request('https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O'),
  ]);
  const stocks = [...parseCompaniesTwse(a), ...parseCompaniesTpex(b)];
  if (stocks.length < 1500) throw new Error(`台股名單筆數異常：${stocks.length}`);
  const universe = { date: time.parts(new Date(), time.ZONES.TW).date, stocks, counts: { tse: stocks.filter(s => s.market === 'tse').length, otc: stocks.filter(s => s.market === 'otc').length } };
  store.set('tw/universe', universe);
  return universe;
}

// 證交所 MI_INDEX 每日收盤（type=ALLBUT0999）
function parseTwseDaily(json) {
  const t = (json.tables || []).find(x => (x.fields || []).includes('證券代號') && (x.fields || []).includes('收盤價'));
  if (!t) return {};
  const f = t.fields; const i = k => f.indexOf(k);
  const out = {};
  for (const r of t.data) {
    const code = r[i('證券代號')];
    if (!isCommon(code)) continue;
    out[code] = { close: num(r[i('收盤價')]), volume: num(r[i('成交股數')]), open: num(r[i('開盤價')]), high: num(r[i('最高價')]), low: num(r[i('最低價')]) };
  }
  return out;
}
function parseTwseIndices(json) {
  const out = {};
  for (const t of json.tables || []) for (const r of t.data || []) {
    if (r[0] === '發行量加權股價指數') out.tse = { close: num(r[1]), changePct: num(r[4]) * (String(r[2]).includes('-') ? -1 : 1) };
  }
  return out;
}
// ETF 等非普通股收盤價（全市場維持率推估用）
function parseTwseEtfCloses(json) {
  const t = (json.tables || []).find(x => (x.fields || []).includes('證券代號') && (x.fields || []).includes('收盤價'));
  const out = {};
  if (!t) return out;
  const ci = t.fields.indexOf('證券代號'), pi = t.fields.indexOf('收盤價');
  for (const r of t.data) if (!isCommon(r[ci])) { const v = num(r[pi]); if (v != null) out[r[ci]] = v; }
  return out;
}
function parseTpexIndex(json) {
  const s = JSON.stringify(json);
  const m = s.match(/櫃買指數[^\d]*([\d,]+\.\d+)/);
  return m ? { otc: { close: num(m[1]) } } : {};
}
function parseTpexDaily(json) {
  const t = json.tables?.[0];
  if (!t) return {};
  const f = t.fields.map(x => x.trim());
  const ix = k => f.findIndex(x => x.startsWith(k));
  const out = {};
  for (const r of t.data) {
    const code = r[ix('代號')];
    if (!isCommon(code)) continue;
    out[code] = { close: num(r[ix('收盤')]), volume: num(r[ix('成交股數')]), open: num(r[ix('開盤')]), high: num(r[ix('最高')]), low: num(r[ix('最低')]), shares: num(r[ix('發行股數')]) };
  }
  return out;
}

async function fetchDay(iso) {
  const c = time.compact(iso);
  const [a, b] = await Promise.all([
    request(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${c}&type=ALLBUT0999&response=json`),
    request(`https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?date=${iso.replace(/-/g, '%2F')}&type=EW&response=json`),
  ]);
  if (a.stat && a.stat !== 'OK') return null; // 休市或未公布
  const tse = parseTwseDaily(a), otc = parseTpexDaily(b);
  if (!Object.keys(tse).length) return null;
  return { date: iso, tse, otc, indices: { ...parseTwseIndices(a), ...parseTpexIndex(b) }, etfCloses: parseTwseEtfCloses(a) };
}

// 盤後：補齊近 70 個工作日歷史；已存在的日子不重抓
async function updateHistory({ days = 70, now = new Date() } = {}) {
  const dates = time.recentWeekdays(days + 30, now);
  const have = new Set(store.list('tw/daily').map(k => k.split('/').pop()));
  let added = 0, checked = 0;
  for (const d of dates) {
    if (have.has(d)) continue;
    if (checked++ > 100) break;
    const day = await fetchDay(d);
    if (day) { store.set(`tw/daily/${d}`, day); added++; }
    await new Promise(r => setTimeout(r, 6000)); // 證交所對連續請求會暫時封鎖，保持 6 秒間隔
  }
  try { // 櫃買指數官方收盤
    const rows = await request('https://www.tpex.org.tw/openapi/v1/tpex_index');
    const m = store.get('tw/otc-index', {});
    for (const r of rows) { const c = num(r.Close), ch = num(r.Change); if (c != null) m[time.isoFromCompact(r.Date)] = { close: c, changePct: ch != null ? (ch / (c - ch)) * 100 : null }; }
    store.set('tw/otc-index', m);
  } catch { /* 非必要 */ }
  const keys = store.list('tw/daily');
  return { added, totalDays: keys.length, latest: keys.at(-1)?.split('/').pop() };
}

function loadHistory(n = 66) {
  return store.list('tw/daily').slice(-n).map(k => store.get(k)).filter(Boolean);
}

// 依歷史收盤計算 1/5/20/60 日報酬與 20 日均量
function computeDaily(universe, hist) {
  const H = hist.length;
  const series = code => hist.map(d => d.tse[code] || d.otc[code] || null);
  return universe.stocks.map(s => {
    const ser = series(s.code);
    // 無成交日收盤為空：往前找最近有收盤的交易日（最多 5 天）
    const close = i => { for (let j = i; j < i + 6 && H - 1 - j >= 0; j++) { const c = ser[H - 1 - j]?.close; if (c != null) return c; } return null; };
    const last = close(0);
    const ret = n => (H > n ? pct(last, close(n)) : null);
    const recent = ser.slice(-66);
    const vols = ser.slice(-20).map(x => x?.volume).filter(v => v != null);
    const volsPrev = ser.slice(-21, -1).map(x => x?.volume).filter(v => v != null);
    const highs20 = ser.slice(-21, -1).map(x => x?.high).filter(v => v != null);
    const highs60 = ser.slice(-61, -1).map(x => x?.high).filter(v => v != null);
    const closes = recent.map(x => x?.close).filter(v => v != null);
    const sma = n => (closes.length >= n ? avg(closes.slice(-n)) : null);
    return { ...s, sma5: sma(5), sma20: sma(20), sma60: sma(60), lastClose: last, returns: { 1: ret(1), 5: ret(5), 20: ret(20), 60: ret(60) }, avgVolume20: avg(vols), lastVolume: ser[H - 1]?.volume ?? null, avgVolume20Prev: avg(volsPrev), high20: highs20.length ? Math.max(...highs20) : null, high60: highs60.length ? Math.max(...highs60) : null, historyDate: hist.at(-1)?.date || null };
  });
}

function yahooSymbol(s) { return s.code + (s.market === 'tse' ? '.TW' : '.TWO'); }

async function updateLive() {
  const uni = store.get('tw/universe');
  if (!uni) throw new Error('台股名單尚未建立');
  const symbols = uni.stocks.map(yahooSymbol);
  const { quotes, errors } = await yahoo.spark([...symbols, '^TWII', '^TWOII'], { range: '1d', interval: '5m', concurrency: 3 });
  const out = [];
  const missing = [];
  for (const s of uni.stocks) {
    const q = quotes[yahooSymbol(s)];
    if (!q || q.price == null) { missing.push(s.code); continue; }
    out.push({ code: s.code, price: q.price, previousClose: q.previousClose, volume: q.volume, high: q.high, low: q.low, marketTime: q.marketTime });
  }
  if (out.length < uni.stocks.length * 0.5) throw new Error(`台股報價筆數不足：${out.length}/${uni.stocks.length}`);
  const idx = k => quotes[k] ? { close: quotes[k].price, previousClose: quotes[k].previousClose, change: pct(quotes[k].price, quotes[k].previousClose), marketTime: quotes[k].marketTime } : null;
  const latestTime = out.map(q => q.marketTime).filter(Boolean).sort().at(-1);
  const live = { source: 'YAHOO_TW', delayMinutes: 20, sourceTimeFrame: '5m', fetchedAt: new Date().toISOString(), sourceTime: latestTime, quotes: out, missingCodes: missing, indices: { tse: idx('^TWII'), otc: idx('^TWOII') }, batchErrors: errors.length };
  store.set('tw/live', live);
  return live;
}

module.exports = { parseTwseEtfCloses, parseTpexIndex, INDUSTRY, isCommon, parseCompaniesTwse, parseCompaniesTpex, parseTwseDaily, parseTpexDaily, parseTwseIndices, updateUniverse, updateHistory, loadHistory, computeDaily, updateLive, yahooSymbol, fetchDay };
