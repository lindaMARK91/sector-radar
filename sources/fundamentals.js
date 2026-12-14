'use strict';
// 台股月營收（證交所／櫃買 OpenAPI 最新月＋公開資訊觀測站歷史月份回補）與集保股權分散（集保結算所開放資料，每週）
const { request } = require('../lib/http');
const store = require('../lib/store');
const { num, avg } = require('../lib/num');
const tw = require('./tw');
const valuation = require('./valuation');
const inst = require('./inst');
const insider = require('./insider');
const { finLatestAll } = require('./feed');

const REV_MONTHS = 36; // 回補與「創新高」比較的月數
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 月營收 ----------
// 民國年月 '11511' → '2026-11'
const rocYm = s => { const t = String(s).trim(); return `${Number(t.slice(0, -2)) + 1911}-${t.slice(-2)}`; };
const prevMonth = ym => { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };

function parseRevenueOpenapi(rows) {
  const out = {}; let month = null;
  for (const r of rows || []) {
    const code = String(r['公司代號'] || '').trim();
    if (!tw.isCommon(code)) continue;
    month = month || rocYm(r['資料年月']);
    out[code] = { rev: num(r['營業收入-當月營收']), lastYear: num(r['營業收入-去年當月營收']), prev: num(r['營業收入-上月營收']), yoy: num(r['營業收入-去年同月增減(%)']), mom: num(r['營業收入-上月比較增減(%)']), cumYoy: num(r['累計營業收入-前期比較增減(%)']), note: r['備註'] && r['備註'] !== '-' ? String(r['備註']).trim() : null };
  }
  return { month, stocks: out };
}

// 公開資訊觀測站 t21sc03（Big5 HTML 已轉 UTF-8）：代號、名稱、當月、上月、去年當月、上月增減%、去年同月增減%、當月累計、去年累計、前期比較%、備註
function parseRevenueMops(html) {
  const out = {};
  const re = /<td align=center>([0-9A-Z]{4,6})<\/td><td align=left>[^<]*<\/td>((?:<td[^>]*>[^<]*<\/td>){9})/gi;
  let m;
  while ((m = re.exec(html))) {
    if (!tw.isCommon(m[1])) continue;
    const v = [...m[2].matchAll(/<td[^>]*>([^<]*)<\/td>/gi)].map(x => x[1].trim());
    out[m[1]] = { rev: num(v[0]), prev: num(v[1]), lastYear: num(v[2]), mom: num(v[3]), yoy: num(v[4]), cumYoy: num(v[7]), note: v[8] && v[8] !== '-' ? v[8] : null };
  }
  return out;
}

async function fetchMopsMonth(ym, market) {
  const [y, m] = ym.split('-').map(Number);
  const url = `https://mopsov.twse.com.tw/nas/t21/${market === 'tse' ? 'sii' : 'otc'}/t21sc03_${y - 1911}_${m}_0.html`;
  const buf = await request(url, { as: 'buffer', timeout: 40000 });
  return parseRevenueMops(new TextDecoder('big5').decode(buf));
}

// 每日：抓 OpenAPI 最新月份；再補齊最近 36 個月（每次最多 maxBackfill 個月，間隔 2 秒）
async function updateRevenue({ maxBackfill = 40 } = {}) {
  const [a, b] = await Promise.all([
    request('https://openapi.twse.com.tw/v1/opendata/t187ap05_L', { timeout: 40000 }),
    request('https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O', { timeout: 40000 }),
  ]);
  const tse = parseRevenueOpenapi(a), otc = parseRevenueOpenapi(b);
  const latest = [tse.month, otc.month].filter(Boolean).sort().at(-1);
  if (!latest) throw new Error('月營收 OpenAPI 沒有資料');
  // 公布期間（每月 1–10 日）資料陸續進來，最新月每天合併更新
  for (const [mk, x] of [['tse', tse], ['otc', otc]]) {
    if (!x.month) continue;
    const key = `tw/revenue/${x.month}`;
    const cur = store.get(key) || { month: x.month, tse: {}, otc: {} };
    const d = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
    cur.seen = cur.seen || {};
    for (const code of Object.keys(x.stocks)) if (!cur[mk][code] && !cur.seen[code]) cur.seen[code] = d; // 第一次看到的日子＝公布日（動態用）
    cur[mk] = { ...cur[mk], ...x.stocks }; cur.updatedAt = new Date().toISOString(); cur.source = cur.source || 'openapi';
    store.set(key, cur);
  }
  let backfilled = 0, ym = latest; const errors = [];
  for (let i = 0; i < REV_MONTHS && backfilled < maxBackfill; i++) {
    ym = i === 0 ? latest : prevMonth(ym);
    const key = `tw/revenue/${ym}`;
    const cur = store.get(key);
    if (cur && Object.keys(cur.tse || {}).length > 500 && Object.keys(cur.otc || {}).length > 400) continue;
    try {
      const t = await fetchMopsMonth(ym, 'tse'); await sleep(2000);
      const o = await fetchMopsMonth(ym, 'otc'); await sleep(2000);
      if (Object.keys(t).length < 300) throw new Error(`${ym} 上市只解析到 ${Object.keys(t).length} 家`);
      store.set(key, { month: ym, tse: { ...t, ...(cur?.tse || {}) }, otc: { ...o, ...(cur?.otc || {}) }, source: 'mops', updatedAt: new Date().toISOString() });
      backfilled++;
    } catch (e) { errors.push(`${ym}：${e.message}`); if (e.status === 429) break; }
  }
  const months = store.list('tw/revenue').length;
  return { latest, months, backfilled, tse: Object.keys(tse.stocks).length, otc: Object.keys(otc.stocks).length, errors: errors.slice(0, 3) };
}

// 每檔：最新月營收年增、月增、連續年增月數、是否 36 個月新高、連續創新高月數
function revenueStats(n = REV_MONTHS + 12) {
  const keys = store.list('tw/revenue').slice(-n);
  const months = keys.map(k => store.get(k)).filter(Boolean);
  if (!months.length) return { month: null, months: 0, stocks: {} };
  const series = {}; // code -> [{month, rev, yoy, mom}]
  for (const mo of months) for (const mk of ['tse', 'otc']) for (const [code, r] of Object.entries(mo[mk] || {})) (series[code] ||= []).push({ month: mo.month, ...r });
  const latestMonth = months.at(-1).month;
  const stocks = {};
  for (const [code, s] of Object.entries(series)) {
    const last = s.at(-1);
    const isHigh = i => { const w = s.slice(Math.max(0, i - (REV_MONTHS - 1)), i).map(x => x.rev).filter(v => v != null); return w.length >= 12 && s[i].rev != null && s[i].rev > Math.max(...w); };
    let highStreak = 0; for (let i = s.length - 1; i >= 0 && isHigh(i); i--) highStreak++;
    let yoyStreak = 0; for (let i = s.length - 1; i >= 0 && s[i].yoy != null && s[i].yoy > 0; i--) yoyStreak++;
    const prior = s.slice(-REV_MONTHS, -1).map(x => x.rev).filter(v => v != null);
    stocks[code] = { month: last.month, current: last.month === latestMonth, rev: last.rev, yoy: last.yoy, mom: last.mom, cumYoy: last.cumYoy, newHigh: isHigh(s.length - 1), highStreak, yoyStreak, highOf: prior.length + 1, note: last.note || null, history: s.slice(-13).map(x => [x.month, x.rev, x.yoy]) };
  }
  return { month: latestMonth, months: months.length, stocks };
}

// ---------- 集保股權分散 ----------
// 開放資料 1-5：資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%；分級 15＝1,000,001 股以上（千張大戶），17＝合計
function parseTdcc(csv) {
  const lines = String(csv).replace(/^﻿/, '').split(/\r?\n/).slice(1);
  let date = null; const stocks = {};
  for (const ln of lines) {
    const c = ln.split(',');
    if (c.length < 6) continue;
    const code = c[1].trim();
    if (!tw.isCommon(code)) continue;
    date = date || `${c[0].slice(0, 4)}-${c[0].slice(4, 6)}-${c[0].slice(6, 8)}`;
    const lv = Number(c[2]);
    const s = stocks[code] ||= {};
    if (lv === 15) { s.bigPct = num(c[5]); s.bigHolders = num(c[3]); }
    else if (lv === 17) { s.holders = num(c[3]); s.shares = num(c[4]); }
    else if (lv >= 12 && lv <= 14) s.midPct = (s.midPct || 0) + (num(c[5]) || 0); // 400–1000 張
  }
  return { date, stocks };
}

async function updateTdcc() {
  const csv = await request('https://opendata.tdcc.com.tw/getOD.ashx?id=1-5', { as: 'text', timeout: 60000 });
  const x = parseTdcc(csv);
  if (!x.date || Object.keys(x.stocks).length < 1000) throw new Error(`集保資料不完整（${Object.keys(x.stocks).length} 檔）`);
  const key = `tw/tdcc/${x.date}`;
  const existed = !!store.get(key);
  const compact = Object.fromEntries(Object.entries(x.stocks).map(([k, v]) => [k, [v.bigPct ?? null, v.holders ?? null, v.bigHolders ?? null, v.midPct != null ? Math.round(v.midPct * 100) / 100 : null]]));
  store.set(key, { date: x.date, stocks: compact, fetchedAt: new Date().toISOString() });
  return { date: x.date, count: Object.keys(compact).length, weeks: store.list('tw/tdcc').length, new: !existed };
}

function tdccStats() {
  const weeks = store.list('tw/tdcc').slice(-13).map(k => store.get(k)).filter(Boolean);
  if (!weeks.length) return { date: null, weeks: 0, stocks: {} };
  const last = weeks.at(-1), w1 = weeks.at(-2), w4 = weeks.length >= 5 ? weeks.at(-5) : null;
  const stocks = {};
  for (const [code, [big, holders, bigHolders]] of Object.entries(last.stocks)) {
    const p1 = w1?.stocks[code], p4 = w4?.stocks[code];
    stocks[code] = {
      bigPct: big, holders, bigHolders,
      bigChg1: p1 && big != null && p1[0] != null ? Math.round((big - p1[0]) * 100) / 100 : null,
      bigChg4: p4 && big != null && p4[0] != null ? Math.round((big - p4[0]) * 100) / 100 : null,
      holdersChg1: p1 && holders && p1[1] ? Math.round((holders / p1[1] - 1) * 10000) / 100 : null,
      holdersChg4: p4 && holders && p4[1] ? Math.round((holders / p4[1] - 1) * 10000) / 100 : null,
      history: weeks.map(w => [w.date, w.stocks[code]?.[0] ?? null, w.stocks[code]?.[1] ?? null]),
    };
  }
  return { date: last.date, prevDate: w1?.date || null, date4: w4?.date || null, weeks: weeks.length, stocks };
}

// ---------- 網站資料（個股＋族群彙總） ----------
function snapshot() {
  const uni = store.get('tw/universe');
  const rev = revenueStats(), td = tdccStats(), vs = valuation.valStats(), is = inst.instStats(), ins = insider.stats(), fl = finLatestAll();
  const rows = (uni?.stocks || []).map(s => {
    const r = rev.stocks[s.code], t = td.stocks[s.code], v = vs.stocks[s.code], n = is.stocks[s.code], d = ins.stocks[s.code], q = fl[s.code];
    return { code: s.code, name: s.name, market: s.market, sector: s.industry,
      yoy: r?.current ? r.yoy : null, mom: r?.current ? r.mom : null, cumYoy: r?.current ? r.cumYoy : null, rev: r?.current ? r.rev : null,
      newHigh: !!(r?.current && r.newHigh), highStreak: r?.current ? r.highStreak : 0, yoyStreak: r?.current ? r.yoyStreak : 0, revMonth: r?.month || null,
      bigPct: t?.bigPct ?? null, bigChg1: t?.bigChg1 ?? null, bigChg4: t?.bigChg4 ?? null, holders: t?.holders ?? null, holdersChg1: t?.holdersChg1 ?? null, holdersChg4: t?.holdersChg4 ?? null,
      pe: v?.pe.v ?? null, pePct: v?.pe.pct ?? null, pb: v?.pb.v ?? null, pbPct: v?.pb.pct ?? null, dy: v?.dy.v ?? null, dyPct: v?.dy.pct ?? null,
      f1: n?.f1 ?? null, t1: n?.t1 ?? null, d1: n?.d1 ?? null, all1: n?.all1 ?? null, f5: n?.f5 ?? null, t5: n?.t5 ?? null, f20: n?.f20 ?? null, t20: n?.t20 ?? null, fS: n?.fS ?? null, tS: n?.tS ?? null, dirPct: d?.dirPct ?? null, pledgePct: d?.pledgePct ?? null,
      season: q?.season ?? null, eps: q?.eps ?? null, qEps: q?.quarterEps ?? null, gm: q?.grossMargin ?? null, om: q?.opMargin ?? null, nm: q?.netMargin ?? null, roe: q?.roe ?? null, debt: q?.debtRatio ?? null };
  });
  const bySector = new Map();
  for (const r of rows) { if (!bySector.has(r.sector)) bySector.set(r.sector, []); bySector.get(r.sector).push(r); }
  const sum = a => { const v = a.filter(x => x != null); return v.length ? v.reduce((x, y) => x + y, 0) : null; };
  const sectors = [...bySector.entries()].map(([name, m]) => {
    const reported = m.filter(x => x.yoy != null);
    return { name, count: m.length, reported: reported.length, yoyMedian: median(reported.map(x => x.yoy)), yoyPositive: reported.filter(x => x.yoy > 0).length, newHighs: m.filter(x => x.newHigh).length, streak3: m.filter(x => x.highStreak >= 3).length, bigChg1Avg: avg(m.map(x => x.bigChg1)), holdersChg1Avg: avg(m.map(x => x.holdersChg1)),
      peMedian: median(m.map(x => x.pe)), pbMedian: median(m.map(x => x.pb)), dyMedian: median(m.map(x => x.dy)), pePctMedian: median(m.map(x => x.pePct)),
      roeMedian: median(m.map(x => x.roe)), gmMedian: median(m.map(x => x.gm)), omMedian: median(m.map(x => x.om)), debtMedian: median(m.map(x => x.debt)), finCount: m.filter(x => x.roe != null).length,
      f1Sum: sum(m.map(x => x.f1)), t1Sum: sum(m.map(x => x.t1)), f5Sum: sum(m.map(x => x.f5)), t5Sum: sum(m.map(x => x.t5)), fBuy: m.filter(x => x.f1 > 0).length, tBuy: m.filter(x => x.t1 > 0).length };
  }).sort((a, b) => (b.yoyMedian ?? -1e9) - (a.yoyMedian ?? -1e9));
  return {
    revenue: { month: rev.month, months: rev.months, reported: rows.filter(r => r.yoy != null).length, newHighs: rows.filter(r => r.newHigh).length, basis: `月營收年增率＝當月營收對去年同月；創新高＝當月營收高於前 ${REV_MONTHS - 1} 個月（至少需 12 個月資料）；連續創新高＝連續幾個月都創新高。每月 10 日前陸續公布，未公布者顯示「—」。`, status: store.status('tw-revenue') },
    tdcc: { date: td.date, prevDate: td.prevDate, date4: td.date4, weeks: td.weeks, basis: '千張大戶＝持股 1,000,001 股以上；比例為占集保庫存數；股東人數為集保合計人數。集保結算所每週公布前一週五資料，開放資料只提供最新一週，週變化從本站開始收錄後累積。', status: store.status('tw-tdcc') },
    val: { date: vs.date, from: vs.from, weeks: vs.weeks, basis: VAL_BASIS, status: store.status('tw-valuation') },
    inst: { date: is.date, days: is.days, basis: INST_BASIS, status: store.status('tw-inst') },
    fin: { season: Object.values(fl)[0]?.season || null, seasons: store.list('tw/fin').length, basis: FIN_BASIS, status: store.status('tw-financials') },
    rows, sectors,
  };
}
const VAL_BASIS = '本益比＝收盤價 ÷ 近四季 EPS（虧損不計算）；股價淨值比＝收盤價 ÷ 每股淨值；殖利率＝近一年現金股利 ÷ 收盤價。資料來自證交所與櫃買中心每日公布。兩年位置＝目前數值在過去兩年每週資料中的百分位，0% 是兩年最低、100% 是兩年最高；本益比與淨值比越低越便宜，殖利率越高越便宜。至少需 20 週資料才計算位置。';
const INST_BASIS = '三大法人買賣超＝買進減賣出，單位張；外資含外資自營商，自營商含自行買賣與避險。連續天數正數為連續買超、負數為連續賣超。資料來自證交所與櫃買中心，每個交易日下午公布。';
const FIN_BASIS = '財報為最新一季累計數。ROE（年化）＝累計歸屬母公司淨利 ÷ 期末母公司權益，再依季數換算成全年；負債比＝總負債 ÷ 總資產；毛利率、營益率、淨利率＝累計毛利、營業利益、淨利 ÷ 累計營收。金融業沒有毛利、營收口徑不同，不計算毛利率、營益率與淨利率。資料來自證交所與櫃買中心開放資料，逐季趨勢從本站開始收錄的季別起累積。';
function median(a) { const v = a.filter(x => x != null).sort((x, y) => x - y); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null; }

function stockDetail(code, snap) {
  const r = revenueStats().stocks[code] || null, t = tdccStats().stocks[code] || null;
  const v = valuation.valStats().stocks[code] || null, n = inst.instStats().stocks[code] || null, d = insider.stats().stocks[code] || null;
  const sn = snap || snapshot();
  const row = sn.rows.find(x => x.code === code);
  const sec = row ? sn.sectors.find(x => x.name === row.sector) : null;
  return { revenue: r, tdcc: t, val: v, inst: n, insider: d, peer: sec ? { sector: sec.name, count: sec.count, peMedian: sec.peMedian, pbMedian: sec.pbMedian, dyMedian: sec.dyMedian } : null };
}

module.exports = { parseRevenueOpenapi, parseRevenueMops, parseTdcc, updateRevenue, updateTdcc, revenueStats, tdccStats, snapshot, stockDetail, rocYm, prevMonth };
