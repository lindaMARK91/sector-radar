'use strict';
// 「指數在被誰拉？」：推估權重 × 個股當日漲跌幅 = 貢獻（百分點）
// 台股：普通股股數 × 前一交易日收盤的市值推估；日股：野村 1321（日經 225）、1306（TOPIX）ETF 每日組成；美股：SPY 持倉權重、QQQ 持倉（可由管理者匯入）
const { request } = require('../lib/http');
const store = require('../lib/store');
const { readSheet } = require('../lib/xlsx');
const { num, pct } = require('../lib/num');
const time = require('../lib/time');
const yahoo = require('./yahoo');
const tw = require('./tw');

const MAX_BASE_GAP_DAYS = 5; // 基準日距報價日超過 5 個日曆日視為過期

// 核心計算：weights 為 {code,name,weight(%)}，quotes 為 Map(code->{change})
function computeContributions(weights, quoteMap) {
  const totalW = weights.reduce((a, w) => a + (w.weight || 0), 0) || 1;
  let covered = 0, up = 0, down = 0, flat = 0, missing = 0, estimate = 0;
  const rows = weights.map(w => {
    const q = quoteMap.get(w.code);
    const weight = (w.weight / totalW) * 100;
    const change = q?.change ?? null;
    if (change == null) { missing++; return { ...w, weight, change: null, contribution: null }; } // 缺報價保留基準權重，不視為平盤
    covered += weight;
    if (change > 0) up++; else if (change < 0) down++; else flat++;
    const contribution = (weight * change) / 100;
    estimate += contribution;
    return { ...w, weight, change, contribution };
  });
  const withC = rows.filter(r => r.contribution != null);
  const pullers = withC.filter(r => r.contribution > 0).sort((a, b) => b.contribution - a.contribution);
  const draggers = withC.filter(r => r.contribution < 0).sort((a, b) => a.contribution - b.contribution);
  const sum = a => a.reduce((x, r) => x + r.contribution, 0);
  const top5Share = pullers.length ? sum(pullers.slice(0, 5)) / (sum(pullers) || 1) : null;
  return { estimate, coverage: covered, up, down, flat, missing, total: rows.length, pullers: pullers.slice(0, 20), draggers: draggers.slice(0, 20), pullSum: sum(pullers), dragSum: sum(draggers), top5Share };
}

function dayGap(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }

function statusFor(baseDate, quoteDate) {
  if (!baseDate) return { ok: false, reason: '基準權重尚未建立，暫停估算' };
  if (!quoteDate) return { ok: false, reason: '尚無報價，暫停估算' };
  const g = dayGap(baseDate, quoteDate);
  if (g < 0) return { ok: false, reason: `基準日 ${baseDate} 晚於報價日 ${quoteDate}，日期無法對齊，暫停估算` };
  if (g > MAX_BASE_GAP_DAYS) return { ok: false, reason: `基準日 ${baseDate} 已過期（距報價日 ${g} 天），暫停估算` };
  return { ok: true, reason: null };
}

// ---------- 台股 ----------
function twWeights(market, liveDate) {
  const uni = store.get('tw/universe');
  const days = tw.loadHistory(10).filter(d => !liveDate || d.date < liveDate);
  const base = days.at(-1);
  if (!uni || !base) return { baseDate: base?.date || null, weights: [], universe: uni?.counts?.[market] || 0 };
  const book = base[market];
  const weights = [];
  let missingBase = 0;
  for (const s of uni.stocks.filter(x => x.market === market)) {
    const close = book[s.code]?.close;
    if (!s.shares || close == null) { missingBase++; continue; }
    weights.push({ code: s.code, name: s.name, weight: s.shares * close, baseClose: close });
  }
  const totalCap = weights.reduce((a, w) => a + w.weight, 0);
  return { baseDate: base.date, sharesDate: uni.date, weights: weights.map(w => ({ ...w, weight: (w.weight / totalCap) * 100 })), missingBase, universe: uni.counts[market], index: market === 'otc' ? (store.get('tw/otc-index', {})[base.date] || null) : (base.indices?.[market] || null) };
}

function twMarket(market) {
  const live = store.get('tw/live');
  const liveDate = live?.sourceTime ? time.parts(new Date(live.sourceTime), time.ZONES.TW).date : null;
  const w = twWeights(market, liveDate);
  const st = statusFor(w.baseDate, liveDate);
  const qm = new Map((live?.quotes || []).map(q => [q.code, { change: pct(q.price, q.previousClose) }]));
  const c = st.ok ? computeContributions(w.weights, qm) : null;
  const idxQuote = live?.indices?.[market] || null;
  return {
    id: market, name: market === 'tse' ? '加權指數' : '櫃買指數', method: '普通股市值推估 · 非官方權重',
    indexQuote: idxQuote ? { ...idxQuote, source: 'Yahoo', delayMinutes: 20 } : null,
    indexQuoteNote: !idxQuote && market === 'otc' ? '櫃買指數盤中報價來源不可用，僅顯示官方收盤與推估值' : null,
    officialClose: w.index ? { ...w.index, date: w.baseDate, source: '證交所' } : null,
    baseDate: w.baseDate, sharesDate: w.sharesDate, quoteDate: liveDate, quoteTime: live?.sourceTime || null,
    status: st, missingBase: w.missingBase, universe: w.universe, ...c,
  };
}

// ---------- 日股 ----------
function parseNomuraCsv(buf) {
  const text = new TextDecoder('shift_jis').decode(buf);
  const lines = text.split(/\r?\n/);
  const date = (lines[0].match(/(\d{8})/) || [])[1];
  const rows = [];
  for (const l of lines.slice(2)) {
    const m = l.split(',').map(x => x.trim());
    if (/^[0-9][0-9A-Z]{3}$/.test(m[0]) && num(m[2]) != null) rows.push({ code: m[0], name: m[1], shares: num(m[2]) });
  }
  return { date: date ? time.isoFromCompact(date) : null, rows };
}

async function updateJpBaskets() {
  const out = {};
  for (const [id, fund, prefix] of [['n225', '1321', 'NK225'], ['topix', '1306', 'TOPIX']]) {
    const html = await request(`https://nextfunds.jp/lineup/${fund}/`, { as: 'text' });
    const links = [...html.matchAll(new RegExp(`https://www\\.nomura-am\\.co\\.jp/fund/etf/portfolio/${prefix}-(\\d{8})-001\\.csv`, 'g'))].map(m => m[0]);
    const url = links.sort().at(0); // 最早的一份 = 當日適用組成
    if (!url) throw new Error(`${prefix} 組成檔連結未找到`);
    const p = parseNomuraCsv(await request(url, { as: 'buffer' }));
    out[id] = { ...p, source: `野村 NEXT FUNDS ${fund} ETF 組成`, url };
  }
  store.set('index/jp-baskets', { fetchedAt: new Date().toISOString(), ...out });
  return { n225: out.n225.rows.length, topix: out.topix.rows.length };
}

function jpMarket(id) {
  const baskets = store.get('index/jp-baskets');
  const hist = store.get('jp/history');
  const live = store.get('jp/live');
  const uni = store.get('jp/universe');
  const names = new Map((uni?.stocks || []).map(s => [s.code, s.name]));
  const b = baskets?.[id];
  const liveDate = live?.sourceTime ? time.parts(new Date(live.sourceTime), time.ZONES.JP).date : null;
  let baseDate = null;
  const weights = [];
  let missingBase = 0;
  for (const r of b?.rows || []) {
    const bars = (hist?.stocks?.[r.code] || []).filter(x => !liveDate || new Date(x[0]).toISOString().slice(0, 10) < liveDate);
    const last = bars.at(-1);
    if (!last) { missingBase++; continue; }
    const d = new Date(last[0]).toISOString().slice(0, 10);
    if (!baseDate || d > baseDate) baseDate = d;
    weights.push({ code: r.code, name: names.get(r.code) || r.name, weight: r.shares * last[1] });
  }
  const st = statusFor(baseDate, liveDate);
  const qm = new Map((live?.quotes || []).map(q => [q.code, { change: pct(q.price, q.previousClose) }]));
  const c = st.ok && weights.length ? computeContributions(weights, qm) : null;
  const iq = live?.indices?.[id];
  return {
    id, name: id === 'n225' ? '日經 225' : 'TOPIX', method: 'ETF股票持倉推估 · 非官方權重', basketSource: b?.source || null, basketDate: b?.date || null,
    indexQuote: iq ? { ...iq, source: 'Yahoo', delayMinutes: 20 } : null, indexQuoteNote: id === 'topix' && !iq ? 'TOPIX 指數報價來源不可用，僅顯示推估值' : null,
    baseDate, quoteDate: liveDate, quoteTime: live?.sourceTime || null, status: c ? st : (weights.length ? st : { ok: false, reason: 'ETF 組成尚未建立，暫停估算' }), missingBase, universe: b?.rows?.length || 0, ...c,
  };
}

// ---------- 美股 ----------
function parseSpyXlsx(buf) {
  const rows = readSheet(buf);
  const asOf = rows.flat().find(x => typeof x === 'string' && /^As of /.test(x));
  const hi = rows.findIndex(r => r.includes('Ticker') && r.includes('Weight'));
  const h = rows[hi];
  const out = [];
  for (const r of rows.slice(hi + 1)) {
    const t = r[h.indexOf('Ticker')], w = num(r[h.indexOf('Weight')]);
    if (!t || w == null || t === '-' || /CASH|USD/.test(t)) continue;
    out.push({ code: String(t).replace('.', '-'), name: r[h.indexOf('Name')], weight: w });
  }
  return { date: asOf ? new Date(asOf.replace('As of ', '') + ' UTC').toISOString().slice(0, 10) : null, rows: out };
}

// QQQ 持倉 CSV（Invesco 下載格式或管理者匯入）：需含 Holding Ticker / Weight 欄位
function parseHoldingsCsv(text) {
  const lines = text.trim().split(/\r?\n/).map(l => l.split(',').map(x => x.replace(/^"|"$/g, '').trim()));
  const h = lines[0].map(x => x.toLowerCase());
  const ti = h.findIndex(x => /ticker|symbol|代號/.test(x)), wi = h.findIndex(x => /weight|權重/.test(x)), ni = h.findIndex(x => /name|名稱/.test(x)), di = h.findIndex(x => /date|日期/.test(x));
  if (ti < 0 || wi < 0) throw new Error('持倉 CSV 需包含代號與權重欄位');
  const rows = lines.slice(1).filter(r => r[ti] && num(r[wi]) != null).map(r => ({ code: r[ti].replace('.', '-'), name: ni >= 0 ? r[ni] : r[ti], weight: num(r[wi]) }));
  return { date: di >= 0 ? lines[1]?.[di] : null, rows };
}

async function updateUsHoldings() {
  const res = {};
  const spy = parseSpyXlsx(await request('https://www.ssga.com/us/en/intermediary/library-content/products/fund-data/etfs/us/holdings-daily-us-en-spy.xlsx', { as: 'buffer' }));
  if (spy.rows.length < 400) throw new Error(`SPY 持倉筆數異常：${spy.rows.length}`);
  res.spx = { ...spy, source: 'SPDR SPY 每日持倉' };
  try {
    const t = await request('https://www.invesco.com/us/financial-products/etfs/holdings/main/holdings/0?audienceType=Investor&action=download&ticker=QQQ', { as: 'text', retries: 0 });
    const q = parseHoldingsCsv(t);
    if (q.rows.length > 80) res.ndx = { ...q, source: 'Invesco QQQ 每日持倉' };
  } catch (e) { res.ndxError = `QQQ 持倉下載失敗（${e.message}），沿用最近一次匯入`; }
  const prev = store.get('index/us-holdings', {});
  const merged = { fetchedAt: new Date().toISOString(), spx: res.spx, ndx: res.ndx || prev.ndx || null, ndxError: res.ndxError || null };
  store.set('index/us-holdings', merged);
  return { spx: spy.rows.length, ndx: merged.ndx?.rows?.length || 0, ndxError: merged.ndxError };
}

function importNdxCsv(text) {
  const q = parseHoldingsCsv(text);
  if (q.rows.length < 80) throw new Error(`筆數過少（${q.rows.length}），NASDAQ 100 應約 100 檔`);
  const prev = store.get('index/us-holdings', {});
  store.set('index/us-holdings', { ...prev, ndx: { ...q, source: '管理者匯入 QQQ 持倉 CSV', importedAt: new Date().toISOString() } });
  return { count: q.rows.length };
}

async function updateUsQuotes() {
  const h = store.get('index/us-holdings');
  if (!h?.spx) throw new Error('SPY 持倉尚未建立');
  const codes = [...new Set([...(h.spx?.rows || []), ...(h.ndx?.rows || [])].map(r => r.code))];
  const { quotes, errors } = await yahoo.spark([...codes, '^GSPC', '^NDX'], { range: '1d', interval: '5m', concurrency: 3 });
  const out = {};
  for (const [sym, q] of Object.entries(quotes)) out[sym] = { price: q.price, previousClose: q.previousClose, marketTime: q.marketTime };
  store.set('index/us-quotes', { fetchedAt: new Date().toISOString(), sourceTime: Object.values(out).map(q => q.marketTime).filter(Boolean).sort().at(-1), quotes: out, batchErrors: errors.length });
  return { count: Object.keys(out).length };
}

function usMarket(id) {
  const h = store.get('index/us-holdings');
  const q = store.get('index/us-quotes');
  const hold = h?.[id];
  const liveDate = q?.sourceTime ? time.parts(new Date(q.sourceTime), time.ZONES.US).date : null;
  const qm = new Map(Object.entries(q?.quotes || {}).map(([k, v]) => [k, { change: pct(v.price, v.previousClose) }]));
  // ETF 持倉日為前一交易日收盤後的組成
  const st = hold ? statusFor(hold.date, liveDate) : { ok: false, reason: id === 'ndx' ? (h?.ndxError || 'QQQ 持倉尚未建立，請由管理者匯入 CSV') + '，暫停估算' : '持倉尚未建立，暫停估算' };
  const c = st.ok ? computeContributions(hold.rows, qm) : null;
  const sym = id === 'spx' ? '^GSPC' : '^NDX';
  const iq = q?.quotes?.[sym];
  return {
    id, name: id === 'spx' ? 'S&P 500' : 'NASDAQ 100', method: 'ETF股票持倉推估 · 非官方權重', basketSource: hold?.source || null, basketDate: hold?.date || null,
    indexQuote: iq ? { close: iq.price, previousClose: iq.previousClose, change: pct(iq.price, iq.previousClose), marketTime: iq.marketTime, source: 'Yahoo', delayMinutes: 15 } : null,
    baseDate: hold?.date || null, quoteDate: liveDate, quoteTime: q?.sourceTime || null, status: st, universe: hold?.rows?.length || 0, ...c,
  };
}

function snapshot(market) {
  if (market === 'TW') return [twMarket('tse'), twMarket('otc')];
  if (market === 'JP') return [jpMarket('n225'), jpMarket('topix')];
  return [usMarket('spx'), usMarket('ndx')];
}

module.exports = { computeContributions, statusFor, parseNomuraCsv, parseSpyXlsx, parseHoldingsCsv, updateJpBaskets, updateUsHoldings, updateUsQuotes, importNdxCsv, snapshot };
