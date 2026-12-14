'use strict';
// 三大法人買賣超（外資、投信、自營商）：證交所 T86、櫃買中心三大法人買賣明細。單位存成張。
const { request } = require('../lib/http');
const store = require('../lib/store');
const { num } = require('../lib/num');
const time = require('../lib/time');

const KEEP = 60; // 保留近 60 個交易日
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lots = x => { const n = num(x); return n == null ? 0 : Math.round(n / 1000); };

// T86：外陸資(不含外資自營商) + 外資自營商 = 外資；投信；自營商合計；三大法人合計
function parseT86(json) {
  if (json?.stat !== 'OK' || !Array.isArray(json.data) || !json.data.length) return null;
  const f = json.fields.map(String);
  const at = (pred) => f.findIndex(pred);
  const ic = at(x => x.includes('證券代號'));
  const iF = at(x => x.startsWith('外陸資買賣超股數'));
  const iFD = at(x => x.startsWith('外資自營商買賣超股數'));
  const iT = at(x => x.startsWith('投信買賣超股數'));
  const iD = at(x => x === '自營商買賣超股數');
  const r = {};
  for (const row of json.data) {
    const c = String(row[ic]).trim(); if (!c) continue;
    r[c] = [lots(row[iF]) + (iFD >= 0 ? lots(row[iFD]) : 0), lots(row[iT]), lots(row[iD])];
  }
  return r;
}
// 櫃買：欄位依序為 代號、名稱、外資(不含外資自營商)買/賣/超、外資自營商買/賣/超、外資合計買/賣/超、投信買/賣/超、自營商(自行)買/賣/超、自營商(避險)買/賣/超、自營商合計買/賣/超、三大法人合計
function parseTpexInst(json) {
  const t = json?.tables?.[0];
  if (!t?.data?.length) return null;
  const r = {};
  for (const row of t.data) {
    const c = String(row[0]).trim(); if (!c || row.length < 24) continue;
    r[c] = [lots(row[10]), lots(row[13]), lots(row[22])];
  }
  return r;
}

async function fetchDay(iso) {
  const tse = parseT86(await request(`https://www.twse.com.tw/rwd/zh/fund/T86?date=${time.compact(iso)}&selectType=ALLBUT0999&response=json`));
  if (!tse) return null; // 休市或尚未公布
  await sleep(1500);
  let otc = null;
  try { otc = parseTpexInst(await request(`https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date=${iso.replace(/-/g, '/')}&response=json`)); } catch { /* 下次補 */ }
  return { tse, otc };
}

// 盤後：補齊近 25 個交易日（交易日以本站日線為準，另加今天）
async function updateInst({ days = 25, now = new Date() } = {}) {
  const today = time.parts(now, time.ZONES.TW);
  const dates = new Set(store.list('tw/daily').slice(-days).map(k => k.split('/').pop()));
  if (!['Sat', 'Sun'].includes(today.weekday) && today.minutes >= 15 * 60) dates.add(today.date);
  const have = new Map(store.list('tw/inst').map(k => [k.split('/').pop(), store.get(k)]));
  let added = 0; const errors = [];
  for (const d of [...dates].sort().reverse()) {
    const h = have.get(d);
    if (h?.tse && h?.otc) continue;
    try {
      const r = await fetchDay(d);
      if (r) { store.set(`tw/inst/${d}`, { d, tse: r.tse, otc: r.otc || h?.otc || null }); added++; }
    } catch (e) { errors.push(`${d}：${e.message}`); if (e.status === 429) break; }
    await sleep(6000); // 證交所對連續請求會暫時封鎖
  }
  const keys = store.list('tw/inst');
  for (const k of keys.slice(0, Math.max(0, keys.length - KEEP))) { try { require('fs').unlinkSync(store.file(k)); } catch { /* ignore */ } }
  const left = store.list('tw/inst');
  if (!left.length) throw new Error('三大法人資料抓取失敗：' + errors.join('；'));
  if (store.get(`tw/daily/${today.date}`) && !store.get(`tw/inst/${today.date}`)?.otc) { const e = new Error(`今日（${today.date}）三大法人尚未公布完整，稍後補查`); e.retry = true; throw e; }
  return { latest: left.at(-1).split('/').pop(), days: left.length, added, errors: errors.slice(0, 5) };
}

// 每檔：今日、5 日、20 日累計；外資與投信連續買（正）／賣（負）天數；近 20 日每日明細
function instStats(n = 20) {
  const days = store.list('tw/inst').slice(-n).map(k => store.get(k)).filter(Boolean);
  if (!days.length) return { date: null, days: 0, stocks: {} };
  const last = days.at(-1);
  const codes = new Set([...Object.keys(last.tse || {}), ...Object.keys(last.otc || {})]);
  const get = (day, c) => day.tse?.[c] || day.otc?.[c] || null;
  const stocks = {};
  for (const c of codes) {
    const series = days.map(d => [d.d, ...(get(d, c) || [null, null, null])]);
    const sum = (i, k) => { const v = series.slice(-k).map(s => s[i + 1]).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
    const streak = i => { let s = 0; for (let j = series.length - 1; j >= 0; j--) { const x = series[j][i + 1]; if (!x) break; if (s === 0) s = x > 0 ? 1 : -1; else if ((x > 0) === (s > 0)) s += s > 0 ? 1 : -1; else break; } return s; };
    const t = series.at(-1);
    stocks[c] = { f1: t[1], t1: t[2], d1: t[3], all1: t[1] != null ? t[1] + t[2] + t[3] : null, f5: sum(0, 5), t5: sum(1, 5), d5: sum(2, 5), f20: sum(0, 20), t20: sum(1, 20), fS: streak(0), tS: streak(1), history: series };
  }
  return { date: last.d, days: days.length, stocks };
}

// 動態用：每天的成交量（張），算法人買賣超占成交量比例
function volumeLots(date) {
  const day = store.get(`tw/daily/${date}`);
  return code => { const x = day?.tse?.[code] || day?.otc?.[code]; return x?.volume ? x.volume / 1000 : null; };
}

module.exports = { parseT86, parseTpexInst, updateInst, instStats, volumeLots, KEEP };
