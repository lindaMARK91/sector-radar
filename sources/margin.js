'use strict';
// 盤後資料：融資餘額（證交所＋櫃買官方金額欄位）、全市場擔保維持率推估、融資維持率最低 TOP 100、CSV 匯入
const { request } = require('../lib/http');
const store = require('../lib/store');
const { num } = require('../lib/num');
const time = require('../lib/time');
const tw = require('./tw');

const LOAN_RATIO = { tse: 0.6, otc: 0.5 }; // 融資成數：上市 6 成、上櫃 5 成（推估用）
const COST_WINDOW = 60;

// ---------- 解析 ----------
function parseTwseMargin(json) {
  if (json.stat !== 'OK') return null;
  const sum = json.tables?.[0];
  const amt = sum?.data?.find(r => r[0].startsWith('融資金額'));
  const lots = sum?.data?.find(r => r[0].startsWith('融資(交易單位)'));
  const out = { date: time.isoFromCompact(json.date), amountK: num(amt?.[5]), prevAmountK: num(amt?.[4]), lots: num(lots?.[5]), stocks: {} };
  const t = json.tables?.find(x => (x.title || '').includes('融資融券彙總'));
  if (t) {
    const f = t.fields; // 前 7 欄為融資：代號,名稱,買進,賣出,現金償還,前日餘額,今日餘額
    for (const r of t.data) out.stocks[r[0]] = { name: r[1], balance: num(r[6]), prev: num(r[5]), etf: !tw.isCommon(r[0]) };
    out.fields = f.slice(0, 7);
  }
  return out;
}
function parseTpexMargin(json) {
  const t = json.tables?.[0];
  if (!t || !t.data?.length) return null;
  const amt = (t.summary || []).find(r => String(r[1]).includes('融資金'));
  const lots = (t.summary || []).find(r => String(r[1]).includes('合計'));
  const out = { date: time.isoFromCompact(json.date), amountK: num(amt?.[6]), prevAmountK: num(amt?.[2]), lots: num(lots?.[6]), stocks: {} };
  for (const r of t.data) out.stocks[r[0]] = { name: r[1], balance: num(r[6]), prev: num(r[2]), etf: !tw.isCommon(r[0]) };
  return out;
}

async function fetchMarginDay(iso) {
  const [a, b] = await Promise.allSettled([
    request(`https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date=${time.compact(iso)}&selectType=ALL&response=json`),
    request(`https://www.tpex.org.tw/www/zh-tw/margin/balance?date=${iso.replace(/-/g, '%2F')}&response=json`),
  ]);
  const twse = a.status === 'fulfilled' ? parseTwseMargin(a.value) : null;
  const tpex = b.status === 'fulfilled' ? parseTpexMargin(b.value) : null;
  // 來源回傳的日期必須與查詢日相同，否則視為未公布
  return {
    date: iso,
    twse: twse && twse.date === iso ? twse : null,
    tpex: tpex && tpex.date === iso ? tpex : null,
    errors: [a.status === 'rejected' ? `證交所：${a.reason.message}` : null, b.status === 'rejected' ? `櫃買：${b.reason.message}` : null].filter(Boolean),
  };
}

// ---------- 融資餘額（億元）----------
function totalsRow(day, prevDay) {
  const y = k => (k == null ? null : k / 1e5); // 仟元 → 億元
  const twse = y(day.twse?.amountK), tpex = y(day.tpex?.amountK);
  const total = twse != null && tpex != null ? twse + tpex : null; // 兩市場皆有值才合計
  const prevTotal = prevDay ? totalsRow(prevDay).total : null;
  return { date: day.date, twse, tpex, total, change: total != null && prevTotal != null ? total - prevTotal : null, complete: twse != null && tpex != null };
}

function totalsTable(n = 10) {
  const days = store.list('margin/days').map(k => store.get(k)).filter(Boolean).filter(d => d.twse || d.tpex);
  const rows = days.map((d, i) => totalsRow(d, days[i - 1]));
  return rows.slice(-Math.max(n, 1)).reverse();
}

// ---------- 全市場擔保維持率（證交所資料推估）----------
function marketRatio(day, closes) {
  if (!day.twse?.amountK || !closes) return null;
  let value = 0, missing = 0;
  for (const [code, s] of Object.entries(day.twse.stocks)) {
    const c = closes[code];
    if (c == null) { if (s.balance) missing++; continue; }
    value += s.balance * 1000 * c;
  }
  return { ratio: (value / (day.twse.amountK * 1000)) * 100, missing };
}

// ---------- 個股推估維持率 ----------
// 推估成本（批次模型）：
// ・餘額增加：以當日收盤價新增一批
// ・餘額減少：當日下跌時先扣成本最高的批次（模擬追繳斷頭），其餘情況按比例扣減（成本不變）
// ・起始餘額以期初收盤價計
function estimateCost(series) { // [{balance, close}] 由舊到新
  let lots = null, prevClose = null;
  for (const p of series) {
    if (p.balance == null || p.close == null) continue;
    if (!lots) { lots = p.balance > 0 ? [{ q: p.balance, c: p.close }] : []; prevClose = p.close; continue; }
    const have = lots.reduce((a, l) => a + l.q, 0);
    const d = p.balance - have;
    if (d > 0) lots.push({ q: d, c: p.close });
    else if (d < 0) {
      let cut = -d;
      if (p.close < prevClose) {
        lots.sort((a, b) => b.c - a.c);
        for (const l of lots) { const t = Math.min(l.q, cut); l.q -= t; cut -= t; if (!cut) break; }
        lots = lots.filter(l => l.q > 0);
      } else if (have > 0) {
        const k = p.balance / have;
        for (const l of lots) l.q *= k;
      }
    }
    prevClose = p.close;
  }
  const q = (lots || []).reduce((a, l) => a + l.q, 0);
  return q > 0 ? lots.reduce((a, l) => a + l.q * l.c, 0) / q : null;
}

function buildRanking({ asOf, limit = 100 } = {}) {
  const uni = store.get('tw/universe');
  const info = new Map((uni?.stocks || []).map(s => [s.code, s]));
  const keys = store.list('margin/days');
  const days = keys.map(k => store.get(k)).filter(d => d && d.twse && d.tpex && (!asOf || d.date <= asOf)).slice(-COST_WINDOW);
  if (days.length < 2) throw new Error('融資個股資料不足兩個交易日');
  const last = days.at(-1);
  const hist = new Map(tw.loadHistory(COST_WINDOW + 10).map(d => [d.date, d]));
  const closeOf = (date, code, mkt) => hist.get(date)?.[mkt]?.[code]?.close ?? null;
  if (!hist.get(last.date)) throw new Error(`收盤價日期 ${last.date} 尚未更新，日期無法對齊`);
  const rows = [];
  for (const mkt of ['tse', 'otc']) {
    const book = mkt === 'tse' ? 'twse' : 'tpex';
    for (const [code, s] of Object.entries(last[book].stocks)) {
      if (!tw.isCommon(code) || s.balance == null || s.balance < 1000) continue;
      const series = days.map(d => ({ balance: d[book]?.stocks?.[code]?.balance ?? null, close: closeOf(d.date, code, mkt) }));
      const close = series.at(-1).close;
      const cost = estimateCost(series);
      if (close == null || !cost) continue;
      const ratio = (close / (cost * LOAN_RATIO[mkt])) * 100;
      const b20 = series.length > 20 ? series.at(-21).balance : series[0].balance;
      rows.push({ code, name: info.get(code)?.name || s.name, market: mkt, ratio, close, cost, balance: s.balance, change1: s.prev != null ? s.balance - s.prev : null, change20: b20 != null ? s.balance - b20 : null, industry: info.get(code)?.industry || '—' });
    }
  }
  rows.sort((a, b) => a.ratio - b.ratio);
  return { date: last.date, rows: rows.slice(0, limit).map((r, i) => ({ rank: i + 1, ...r })), universe: rows.length, windowDays: days.length };
}

// ---------- CSV 匯入（授權未就緒時）----------
const CSV_COLUMNS = ['date', 'code', 'name', 'ratio', 'close', 'cost', 'balance', 'change1', 'change20', 'industry'];
function parseCsv(text) {
  const rows = []; let cur = [''], q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cur[cur.length - 1] += '"'; i++; } else if (c === '"') q = false; else cur[cur.length - 1] += c; }
    else if (c === '"') q = true; else if (c === ',') cur.push(''); else if (c === '\n') { rows.push(cur); cur = ['']; } else if (c !== '\r') cur[cur.length - 1] += c;
  }
  if (cur.length > 1 || cur[0]) rows.push(cur);
  return rows.map(r => r.map(x => x.trim())).filter(r => r.some(Boolean));
}

function validateRankingCsv(text) {
  const errors = [];
  const rows = parseCsv(text.replace(/^﻿/, ''));
  if (!rows.length) return { ok: false, errors: ['檔案是空的'] };
  const h = rows[0].map(x => x.toLowerCase());
  const missingCols = CSV_COLUMNS.filter(c => !h.includes(c));
  if (missingCols.length) return { ok: false, errors: [`缺少欄位：${missingCols.join(', ')}`] };
  const idx = Object.fromEntries(CSV_COLUMNS.map(c => [c, h.indexOf(c)]));
  const seen = new Set(), dates = new Set();
  const out = [];
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const g = c => r[idx[c]];
    const rec = { code: g('code'), name: g('name'), industry: g('industry') || '—', date: g('date') };
    for (const c of ['ratio', 'close', 'cost', 'balance', 'change1', 'change20']) {
      rec[c] = num(g(c));
      if (rec[c] == null && !['change1', 'change20'].includes(c)) errors.push(`第 ${line} 列 ${c} 不是有效數值`);
    }
    if (!tw.isCommon(rec.code || '')) errors.push(`第 ${line} 列代號 ${rec.code} 不是上市櫃普通股代號`);
    if (seen.has(rec.code)) errors.push(`第 ${line} 列代號 ${rec.code} 重複`);
    seen.add(rec.code);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rec.date || '')) errors.push(`第 ${line} 列日期格式需為 YYYY-MM-DD`);
    dates.add(rec.date);
    if (rec.ratio != null && (rec.ratio <= 0 || rec.ratio > 2000)) errors.push(`第 ${line} 列維持率 ${rec.ratio} 超出合理範圍`);
    if (rec.balance != null && rec.balance < 1000) errors.push(`第 ${line} 列融資餘額 ${rec.balance} 張低於 1,000 張門檻`);
    if (rec.close != null && rec.close <= 0) errors.push(`第 ${line} 列收盤價需大於 0`);
    out.push(rec);
  });
  if (dates.size > 1) errors.push(`資料日期不一致：${[...dates].join('、')}`);
  if (!out.length) errors.push('沒有資料列');
  if (out.length > 100) errors.push(`資料列 ${out.length} 筆超過 100 筆`);
  for (let i = 1; i < out.length; i++) if (out[i].ratio != null && out[i - 1].ratio != null && out[i].ratio < out[i - 1].ratio) { errors.push(`第 ${i + 2} 列維持率未依由低到高排列`); break; }
  if (errors.length) return { ok: false, errors: errors.slice(0, 30), count: out.length };
  return { ok: true, date: [...dates][0], rows: out.map((r, i) => ({ rank: i + 1, ...r })) };
}

function saveRanking(r, source) {
  const below130 = r.rows.filter(x => x.ratio < 130).length;
  const rec = { ...r, source, updatedAt: new Date().toISOString(), count: r.rows.length, below130 };
  store.set('margin/ranking', rec);
  store.set(`margin/ranking-snapshots/${r.date}`, rec); // 每日快照
  const log = store.get('margin/ranking-log', []);
  log.unshift({ at: rec.updatedAt, date: r.date, source, count: rec.count, below130 });
  store.set('margin/ranking-log', log.slice(0, 200));
  return rec;
}

function importRankingCsv(text) {
  const v = validateRankingCsv(text);
  if (!v.ok) { // 失敗不替換現有排行
    const log = store.get('margin/ranking-log', []);
    log.unshift({ at: new Date().toISOString(), source: 'csv', ok: false, errors: v.errors.slice(0, 5) });
    store.set('margin/ranking-log', log.slice(0, 200));
    return v;
  }
  return { ok: true, ...saveRanking(v, '管理者 CSV 匯入') };
}

// ---------- 市場維持率序列（三條分開儲存）----------
// series: twse-market（證交所資料推估，含 ETF）、wantgoo-tse-exetf、wantgoo-otc-exetf（玩股網，CSV 匯入）
const SERIES = {
  'twse-market': { name: '證交所全市場擔保維持率', basis: '證交所資料推估：Σ(個股融資餘額張數×1000×收盤價)／證交所融資金額，含 ETF', source: '證交所' },
  'wantgoo-tse-exetf': { name: '上市融資維持率（扣除 ETF）', basis: '玩股網口徑，扣除 ETF', source: '玩股網（CSV 匯入）' },
  'wantgoo-otc-exetf': { name: '上櫃融資維持率（扣除 ETF）', basis: '玩股網口徑，扣除 ETF', source: '玩股網（CSV 匯入）' },
};
function getSeries(id) { return store.get(`margin/series/${id}`, { id, ...SERIES[id], points: [] }); }
function upsertPoints(id, points) {
  const s = getSeries(id);
  const m = new Map(s.points.map(p => [p.date, p]));
  for (const p of points) m.set(p.date, p);
  s.points = [...m.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-400);
  s.updatedAt = new Date().toISOString();
  store.set(`margin/series/${id}`, s);
  return s;
}
function importSeriesCsv(id, text) {
  if (!SERIES[id] || id === 'twse-market') return { ok: false, errors: ['此序列不接受匯入'] };
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const h = rows[0]?.map(x => x.toLowerCase()) || [];
  const di = h.indexOf('date'), vi = h.indexOf('value');
  if (di < 0 || vi < 0) return { ok: false, errors: ['需包含 date,value 欄位'] };
  const errors = [], pts = [], seen = new Set();
  rows.slice(1).forEach((r, i) => {
    const v = num(r[vi]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r[di])) errors.push(`第 ${i + 2} 列日期格式錯誤`);
    else if (v == null || v <= 0 || v > 1000) errors.push(`第 ${i + 2} 列數值無效`);
    else if (seen.has(r[di])) errors.push(`第 ${i + 2} 列日期重複`);
    else { seen.add(r[di]); pts.push({ date: r[di], value: v }); }
  });
  if (errors.length) return { ok: false, errors: errors.slice(0, 20) };
  return { ok: true, count: pts.length, series: upsertPoints(id, pts).points.length };
}

// ---------- 排程工作 ----------
async function updateDays({ days = 12, now = new Date() } = {}) {
  const dates = time.recentWeekdays(days, now).reverse();
  const results = [];
  for (const d of dates) {
    const existing = store.get(`margin/days/${d}`);
    if (existing?.twse && existing?.tpex && d !== dates.at(-1)) continue;
    const day = await fetchMarginDay(d);
    if (day.twse || day.tpex) {
      // 證交所說明：以次日「前日餘額」為準，回填前一交易日金額
      const prevKey = store.list('margin/days').filter(k => k.split('/').pop() < d).at(-1);
      if (prevKey && day.twse?.prevAmountK) { const p = store.get(prevKey); if (p?.twse && p.twse.amountK !== day.twse.prevAmountK) { p.twse.amountK = day.twse.prevAmountK; p.twse.revised = true; store.set(prevKey, p); } }
      store.set(`margin/days/${d}`, { ...existing, ...day, twse: day.twse || existing?.twse || null, tpex: day.tpex || existing?.tpex || null });
    }
    results.push({ date: d, twse: !!day.twse, tpex: !!day.tpex, errors: day.errors });
    await new Promise(r => setTimeout(r, 3000));
  }
  return results;
}

async function jobTotals({ now = new Date() } = {}) {
  const today = time.parts(now, time.ZONES.TW).date;
  const res = await updateDays({ days: 12, now });
  // 市場維持率推估
  for (const k of store.list('margin/days').slice(-60)) {
    const d = store.get(k);
    const hist = store.get(`tw/daily/${d.date}`);
    if (!hist || !d.twse) continue;
    const closes = { ...Object.fromEntries(Object.entries(hist.tse).map(([c, v]) => [c, v.close])), ...(hist.etfCloses || {}) };
    const m = marketRatio(d, closes);
    if (m) upsertPoints('twse-market', [{ date: d.date, value: m.ratio, missing: m.missing }]);
  }
  const t = res.find(r => r.date === today);
  if (!t || !t.twse || !t.tpex) { const e = new Error(`今日（${today}）融資資料尚未完整公布：證交所${t?.twse ? '已' : '未'}公布、櫃買${t?.tpex ? '已' : '未'}公布`); e.retry = true; throw e; }
  return { date: today, rows: totalsTable(10).length };
}

async function jobRanking({ now = new Date() } = {}) {
  const today = time.parts(now, time.ZONES.TW).date;
  await updateDays({ days: COST_WINDOW + 5, now });
  const r = buildRanking();
  if (r.date !== today) { const cur = store.get('margin/ranking'); if (!cur || cur.date < r.date) saveRanking(r, '證交所＋櫃買官方融資餘額推估'); const e = new Error(`今日（${today}）個股融資資料尚未公布，保留 ${r.date} 排行`); e.retry = true; throw e; }
  const rec = saveRanking(r, '證交所＋櫃買官方融資餘額推估');
  return { date: rec.date, count: rec.count, below130: rec.below130 };
}

module.exports = { LOAN_RATIO, SERIES, parseTwseMargin, parseTpexMargin, totalsRow, totalsTable, marketRatio, estimateCost, buildRanking, validateRankingCsv, importRankingCsv, saveRanking, importSeriesCsv, getSeries, upsertPoints, jobTotals, jobRanking, updateDays, parseCsv };
