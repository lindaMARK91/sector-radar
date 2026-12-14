'use strict';
// 董監持股與質押（證交所／櫃買董監事持股餘額明細，每月）＋股利（上市股利分派情形、上市櫃除權息預告）
const { request } = require('../lib/http');
const store = require('../lib/store');
const { num } = require('../lib/num');
const time = require('../lib/time');
const { parseCsv } = require('./margin');

const isBoard = t => /董事|監察人/.test(t || ''); // 含法人代表人、獨立董事
const isMajor = t => /大股東/.test(t || '');

// 明細列 → 每家公司彙總：[董監持股, 董監設質, 大股東持股]，股數。
// 同一法人占多席時會重複列出，依姓名去重（取最大值）。
function aggregateHoldings(rows) {
  const per = new Map(); let ym = null;
  for (const r of rows) {
    const code = String(r['公司代號'] || '').trim(); if (!code) continue;
    const t = r['職稱'], name = String(r['姓名'] || '').trim(), held = num(r['目前持股']) || 0, pledged = num(r['設質股數']) || 0;
    const o = per.get(code) || { board: new Map(), major: new Map() };
    per.set(code, o);
    const put = (m) => { const x = m.get(name); if (!x || held > x[0]) m.set(name, [held, pledged]); };
    if (isBoard(t)) put(o.board); else if (isMajor(t)) put(o.major);
    ym = ym || r['資料年月'];
  }
  const out = {};
  for (const [code, o] of per) {
    const b = [...o.board.values()], m = [...o.major.values()];
    out[code] = [b.reduce((a, x) => a + x[0], 0), b.reduce((a, x) => a + x[1], 0), m.reduce((a, x) => a + x[0], 0)];
  }
  return { month: ym ? rocMonth(ym) : null, stocks: out };
}
function rocMonth(s) { s = String(s).replace(/\D/g, ''); return `${Number(s.slice(0, -2)) + 1911}-${s.slice(-2)}`; }
function rowsFrom(text) {
  const t = String(text).replace(/^﻿/, '').trim();
  if (t.startsWith('[')) return JSON.parse(t);
  const rows = parseCsv(t); const h = rows[0];
  return rows.slice(1).map(r => Object.fromEntries(h.map((k, i) => [k, r[i]])));
}

// 上市股利分派情形
function parseDividends(rows) {
  const out = {};
  for (const r of rows || []) {
    const code = String(r['公司代號'] || '').trim(); if (!code) continue;
    const cash = (num(r['股東配發-盈餘分配之現金股利(元/股)']) || 0) + (num(r['股東配發-法定盈餘公積發放之現金(元/股)']) || 0) + (num(r['股東配發-資本公積發放之現金(元/股)']) || 0);
    const stock = (num(r['股東配發-盈餘轉增資配股(元/股)']) || 0) + (num(r['股東配發-法定盈餘公積轉增資配股(元/股)']) || 0) + (num(r['股東配發-資本公積轉增資配股(元/股)']) || 0);
    const board = r['董事會（擬議）股利分派日'] ? time.rocToIso(r['董事會（擬議）股利分派日']) : null;
    (out[code] = out[code] || []).push({ y: Number(r['股利年度']) + 1911, p: r['股利所屬年(季)度'] || '年度', cash: round4(cash), stock: round4(stock), board, prog: String(r['決議（擬議）進度'] || '').replace(/<br>/g, '') });
  }
  return out;
}
const round4 = n => Math.round(n * 10000) / 10000;

// 除權息預告：上市 TWT48U_ALL、上櫃 tpex_exright_prepost
function parseExTwse(rows) {
  return (rows || []).map(r => ({ code: String(r.Code || '').trim(), date: time.rocToIso(r.Date), kind: r.Exdividend, cash: num(r.CashDividend), stockRatio: num(r.StockDividendRatio) })).filter(x => x.code);
}
function parseExTpex(rows) {
  return (rows || []).map(r => ({ code: String(r.SecuritiesCompanyCode || '').trim(), date: time.rocToIso(r.ExRrightsExDividendDate), kind: String(r.ExRrightsExDividend || '').replace('除', ''), cash: num(r.CashDividend), stockRatio: num(r.StockDividendRatio) || null })).filter(x => x.code);
}

async function update() {
  const results = await Promise.allSettled([
    request('https://openapi.twse.com.tw/v1/opendata/t187ap11_L', { as: 'text', timeout: 60000 }),
    request('https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap11_O', { as: 'text', timeout: 60000 }),
    request('https://openapi.twse.com.tw/v1/opendata/t187ap45_L', { timeout: 60000 }),
    request('https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL'),
    request('https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost'),
  ]);
  const [hl, ho, dv, xt, xo] = results;
  const errors = results.filter(r => r.status === 'rejected').map(r => r.reason.message);
  const out = {};
  // 1) 董監持股：依資料年月存一份，累積後可看月變化
  for (const [res, mk] of [[hl, 'tse'], [ho, 'otc']]) {
    if (res.status !== 'fulfilled') continue;
    const a = aggregateHoldings(rowsFrom(res.value));
    if (!a.month) continue;
    const key = `tw/insider/${a.month}`;
    const cur = store.get(key) || { month: a.month, tse: null, otc: null };
    cur[mk] = a.stocks; store.set(key, cur);
    out[mk] = { month: a.month, companies: Object.keys(a.stocks).length };
  }
  // 2) 股利：合併保存（開放資料只給近兩個股利年度）
  if (dv.status === 'fulfilled') {
    const all = store.get('tw/dividends', {});
    const add = parseDividends(dv.value);
    for (const [code, list] of Object.entries(add)) {
      const m = new Map((all[code] || []).map(e => [e.y + e.p, e]));
      for (const e of list) m.set(e.y + e.p, e);
      all[code] = [...m.values()].sort((a, b) => (b.board || '').localeCompare(a.board || '') || b.y - a.y);
    }
    store.set('tw/dividends', all);
    out.dividends = Object.keys(add).length;
  }
  // 3) 除權息預告：合併保存近兩年
  if (xt.status === 'fulfilled' || xo.status === 'fulfilled') {
    const ex = store.get('tw/exdiv', {});
    for (const e of [...(xt.status === 'fulfilled' ? parseExTwse(xt.value) : []), ...(xo.status === 'fulfilled' ? parseExTpex(xo.value) : [])]) {
      const list = ex[e.code] || (ex[e.code] = []);
      const i = list.findIndex(x => x.date === e.date && x.kind === e.kind);
      const rec = { date: e.date, kind: e.kind, cash: e.cash, stockRatio: e.stockRatio };
      if (i >= 0) list[i] = rec; else list.push(rec);
    }
    const cutoff = new Date(Date.now() - 730 * 86400000).toISOString().slice(0, 10);
    for (const k of Object.keys(ex)) { ex[k] = ex[k].filter(x => x.date >= cutoff).sort((a, b) => b.date.localeCompare(a.date)); if (!ex[k].length) delete ex[k]; }
    store.set('tw/exdiv', ex);
    out.exdiv = Object.keys(ex).length;
  }
  if (!out.tse && !out.otc && !out.dividends) throw new Error('董監持股與股利抓取失敗：' + errors.join('；'));
  return { ...out, errors };
}

// 每檔：董監持股比例、質押比例、月變化、大股東持股；股利紀錄與除權息
function stats() {
  const uni = store.get('tw/universe');
  const shares = new Map((uni?.stocks || []).map(s => [s.code, s.shares]));
  const all = store.list('tw/insider').slice(-36).map(k => store.get(k)).filter(Boolean);
  const months = all.slice(-2);
  const last = months.at(-1), prev = months.length > 1 ? months[0] : null;
  const pick = (m, code) => m?.tse?.[code] || m?.otc?.[code] || null;
  const divs = store.get('tw/dividends', {}), ex = store.get('tw/exdiv', {});
  const stocks = {};
  const codes = new Set([...Object.keys(last?.tse || {}), ...Object.keys(last?.otc || {}), ...Object.keys(divs), ...Object.keys(ex)]);
  for (const code of codes) {
    const sh = shares.get(code), h = pick(last, code), p = pick(prev, code);
    const pct = x => (x && sh ? (x / sh) * 100 : null);
    stocks[code] = {
      month: last?.month || null,
      dirPct: h ? pct(h[0]) : null, pledgePct: h && h[0] ? (h[1] / h[0]) * 100 : null, majorPct: h ? pct(h[2]) : null,
      dirChg: h && p && sh ? pct(h[0]) - pct(p[0]) : null, prevMonth: p ? prev.month : null,
      dividends: (divs[code] || []).slice(0, 8), exdiv: (ex[code] || []).slice(0, 6),
      // 每月：[月份, 董監持股%, 質押%, 大股東持股%]（股數以目前發行股數換算）
      history: all.map(m => { const x = pick(m, code); return x ? [m.month, pct(x[0]), x[0] ? (x[1] / x[0]) * 100 : null, pct(x[2])].map(v => (typeof v === 'number' ? Math.round(v * 100) / 100 : v)) : null; }).filter(Boolean),
    };
  }
  return { month: last?.month || null, prevMonth: prev?.month || null, stocks };
}

module.exports = { aggregateHoldings, rowsFrom, parseDividends, parseExTwse, parseExTpex, update, stats, rocMonth };
