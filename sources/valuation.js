'use strict';
// 估值：本益比、殖利率、股價淨值比（證交所／櫃買中心每日公布）。
// 每日存最新一筆；另回補近兩年每週一筆，用來算「目前在自己過去兩年的什麼位置」。
const { request } = require('../lib/http');
const store = require('../lib/store');
const { num } = require('../lib/num');
const time = require('../lib/time');

const HIST_WEEKS = 104;
const KEEP_DAILY = 30; // 近 30 天保留每日，較舊的只留每週一筆
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pos = x => { const n = num(x); return n != null && n > 0 ? n : null; }; // 本益比／淨值比：虧損或無資料為 null
const yld = x => num(x); // 殖利率 0 代表沒配息，保留

function byField(fields, ...keys) { return fields.findIndex(f => keys.some(k => String(f).includes(k))); }

// 證交所 BWIBBU_d（依日期查全部上市）
function parseTwseDay(json) {
  if (json?.stat !== 'OK' || !Array.isArray(json.data) || !json.data.length) return null;
  const f = json.fields || [];
  const ic = byField(f, '證券代號'), ipe = byField(f, '本益比'), idy = byField(f, '殖利率'), ipb = byField(f, '股價淨值比');
  const r = {};
  for (const row of json.data) { const c = String(row[ic]).trim(); if (c) r[c] = [pos(row[ipe]), yld(row[idy]), pos(row[ipb])]; }
  return r;
}
// 櫃買中心 peQryDate（依日期查全部上櫃）
function parseTpexDay(json) {
  const t = json?.tables?.[0];
  if (!t?.data?.length) return null;
  const f = t.fields || [];
  const ic = byField(f, '股票代號', '代號'), ipe = byField(f, '本益比'), idy = byField(f, '殖利率'), ipb = byField(f, '股價淨值比');
  const r = {};
  for (const row of t.data) { const c = String(row[ic]).trim(); if (c) r[c] = [pos(row[ipe]), yld(row[idy]), pos(row[ipb])]; }
  return r;
}
// 開放資料（最新一日）
function parseTwseOpenapi(rows) {
  const r = {}; let d = null;
  for (const x of rows || []) { const c = String(x.Code || '').trim(); if (!c) continue; r[c] = [pos(x.PEratio), yld(x.DividendYield), pos(x.PBratio)]; d = d || x.Date; }
  return { date: d ? time.rocToIso(d) : null, rows: r };
}
function parseTpexOpenapi(rows) {
  const r = {}; let d = null;
  for (const x of rows || []) { const c = String(x.SecuritiesCompanyCode || '').trim(); if (!c) continue; r[c] = [pos(x.PriceEarningRatio), yld(x.YieldRatio), pos(x.PriceBookRatio)]; d = d || x.Date; }
  return { date: d ? time.rocToIso(d) : null, rows: r };
}

async function fetchDay(iso) {
  const tse = parseTwseDay(await request(`https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?date=${time.compact(iso)}&selectType=ALL&response=json`));
  if (!tse) return null; // 休市
  await sleep(1500);
  let otc = null;
  try { otc = parseTpexDay(await request(`https://www.tpex.org.tw/www/zh-tw/afterTrading/peQryDate?date=${iso.replace(/-/g, '/')}&response=json`)); } catch { /* 上櫃缺一天不影響 */ }
  return { ...tse, ...(otc || {}) };
}

function weekKey(iso) { // 該週的週一，用來判斷這週是否已有資料
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

function prune(latest) {
  const keys = store.list('tw/val');
  const cutoff = addDays(latest, -KEEP_DAILY), oldest = addDays(latest, -7 * (HIST_WEEKS + 2));
  const seenWeek = new Set();
  let removed = 0;
  for (const k of keys.slice().reverse()) { // 新到舊：較舊的週只留最晚一天
    const d = k.split('/').pop();
    const wk = weekKey(d);
    const keep = d >= oldest && (d >= cutoff || !seenWeek.has(wk));
    seenWeek.add(wk);
    if (!keep) { try { require('fs').unlinkSync(store.file(k)); removed++; } catch { /* ignore */ } }
  }
  return removed;
}

async function updateValuation({ maxBackfill = 60, now = new Date() } = {}) {
  const errors = [];
  let latest = null;
  // 1) 最新一日（開放資料，另一個主機，不受證交所網頁限流影響）
  try {
    const [a, b] = await Promise.allSettled([
      request('https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL'),
      request('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis'),
    ]);
    const tse = a.status === 'fulfilled' ? parseTwseOpenapi(a.value) : null;
    const otc = b.status === 'fulfilled' ? parseTpexOpenapi(b.value) : null;
    if (a.status === 'rejected') errors.push('上市：' + a.reason.message);
    if (b.status === 'rejected') errors.push('上櫃：' + b.reason.message);
    latest = tse?.date || otc?.date;
    if (latest) {
      const prev = store.get(`tw/val/${latest}`)?.r || {};
      store.set(`tw/val/${latest}`, { d: latest, r: { ...prev, ...(tse?.date === latest ? tse.rows : {}), ...(otc?.date === latest ? otc.rows : {}) } });
    }
  } catch (e) { errors.push(e.message); }
  latest = latest || time.parts(now, time.ZONES.TW).date;

  // 2) 回補近兩年每週一筆（每週取週五，休市往前找）
  const empty = new Set(store.get('tw/val-empty', []));
  const haveWeeks = new Set([...store.list('tw/val').map(k => weekKey(k.split('/').pop())), ...empty]);
  let backfilled = 0, tried = 0;
  const lastFri = (() => { let d = latest; while (new Date(d + 'T00:00:00Z').getUTCDay() !== 5) d = addDays(d, -1); return d; })();
  for (let w = 0; w < HIST_WEEKS && tried < maxBackfill; w++) {
    const fri = addDays(lastFri, -7 * w);
    if (haveWeeks.has(weekKey(fri))) continue;
    tried++;
    let found = false, failed = false;
    for (let back = 0; back < 5; back++) {
      const d = addDays(fri, -back);
      let r = null;
      try { r = await fetchDay(d); } catch (e) { errors.push(`${d}：${e.message}`); failed = true; if (e.status === 429) w = HIST_WEEKS; break; }
      await sleep(6000); // 證交所對連續請求會暫時封鎖（與日線回補相同間隔）
      if (r) { store.set(`tw/val/${d}`, { d, r }); backfilled++; found = true; break; }
    }
    if (!found && !failed) { empty.add(weekKey(fri)); store.set('tw/val-empty', [...empty]); } // 整週休市（如春節）不再重試
  }
  const removed = prune(latest);
  const keys = store.list('tw/val');
  if (!keys.length) throw new Error('估值資料抓取失敗：' + errors.join('；'));
  const today = time.parts(now, time.ZONES.TW).date;
  if (store.get(`tw/daily/${today}`) && keys.at(-1).split('/').pop() < today) { const e = new Error(`今日（${today}）本益比資料尚未公布，稍後補查`); e.retry = true; throw e; }
  return { latest: keys.at(-1).split('/').pop(), samples: keys.length, backfilled, removed, errors: errors.slice(0, 5) };
}

function weeksCovered() { return new Set([...store.list('tw/val').map(k => weekKey(k.split('/').pop())), ...store.get('tw/val-empty', [])]).size; }

// 每檔：目前值、兩年內百分位、最低／中位／最高、每週歷史
function valStats() {
  const keys = store.list('tw/val');
  if (!keys.length) return { date: null, from: null, weeks: 0, stocks: {} };
  const days = keys.map(k => store.get(k)).filter(Boolean);
  // 每週只取最後一天做歷史分布，避免近 30 天每日資料加重權重
  const weekly = new Map();
  for (const d of days) weekly.set(weekKey(d.d), d);
  const hist = [...weekly.values()].sort((a, b) => a.d.localeCompare(b.d));
  const last = days.at(-1);
  const stocks = {};
  for (const code of Object.keys(last.r)) {
    const cur = last.r[code];
    const series = hist.map(h => [h.d, ...(h.r[code] || [null, null, null])]);
    const one = (i, cur) => {
      const v = series.map(s => s[i + 1]).filter(x => x != null).sort((a, b) => a - b);
      if (cur == null || v.length < 20) return { v: cur, pct: null, min: v[0] ?? null, med: v.length ? v[Math.floor(v.length / 2)] : null, max: v.at(-1) ?? null, n: v.length };
      const below = v.filter(x => x < cur).length, eq = v.filter(x => x === cur).length;
      return { v: cur, pct: ((below + eq / 2) / v.length) * 100, min: v[0], med: v[Math.floor(v.length / 2)], max: v.at(-1), n: v.length };
    };
    stocks[code] = { pe: one(0, cur[0]), dy: one(1, cur[1]), pb: one(2, cur[2]), history: series };
  }
  return { date: last.d, from: hist[0]?.d || null, weeks: hist.length, stocks };
}

module.exports = { weeksCovered, parseTwseDay, parseTpexDay, parseTwseOpenapi, parseTpexOpenapi, updateValuation, valStats, weekKey, HIST_WEEKS };
