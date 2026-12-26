'use strict';
// 每晚成長股名單（台股，投資期 3～6 個月）：彙整月營收、財報、股價、法人、估值與融資資料，交給 lib/growth-score.js 計分與決定進出。
const fs = require('fs');
const path = require('path');
const { request } = require('../lib/http');
const store = require('../lib/store');
const time = require('../lib/time');
const { num, avg, round } = require('../lib/num');
const G = require('../lib/growth-score');
const tw = require('./tw');
const margin = require('./margin');
const valuation = require('./valuation');

const HISTORY = 130; // 讀取的交易日數（季線＋60 日報酬至少需 80 日）
const INST_DAYS = 10;

// 公開資訊觀測站 t163sb04（全市場綜合損益彙總，年初累計，單位千元）：各產業格式欄位不同，依表頭名稱取值
function parseIncomeMops(html) {
  const text = s => s.replace(/<[^>]*>/g, '').replace(/&nbsp;|\s/g, '');
  const out = {};
  for (const t of String(html).match(/<table class=['"]hasBorder['"][\s\S]*?<\/table>/g) || []) {
    const h = [...t.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map(m => text(m[1]));
    const at = (...names) => { for (const n of names) { const i = h.indexOf(n); if (i >= 0) return i; } return -1; };
    const ix = { rev: at('營業收入', '淨收益', '收益', '收入'), gross: at('營業毛利（毛損）淨額', '營業毛利（毛損）'), op: at('營業利益（損失）', '營業利益'), net: at('淨利（淨損）歸屬於母公司業主', '淨利（損）歸屬於母公司業主'), eps: at('基本每股盈餘（元）') };
    for (const tr of t.match(/<tr class=['"](?:even|odd)['"][\s\S]*?<\/tr>/g) || []) {
      const c = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => text(m[1]));
      if (!tw.isCommon(c[0])) continue;
      out[c[0]] = Object.fromEntries(Object.entries(ix).map(([k, i]) => [k, i < 0 ? null : num(c[i])]));
    }
  }
  return out;
}

// ---------- 處置股、變更交易、管理股票 ----------
const rocDates = s => [...String(s).matchAll(/(\d{3})\/?(\d{2})\/?(\d{2})/g)].map(m => `${Number(m[1]) + 1911}-${m[2]}-${m[3]}`);
function parseRestricted({ punish = [], altered = [], disposal = [], cmode = [] }, date) {
  const out = {};
  const active = p => { const [a, b] = rocDates(p); return !a || !b || b >= date; }; // 已公布但尚未開始的處置也算
  for (const r of altered) out[r.Code] = '變更交易';
  for (const r of cmode) if (/\S/.test(`${r.AlteredTrading}${r.PeriodicTrading}${r.ManagedStock}${r.SuspensionOfTrading}`)) out[r.SecuritiesCompanyCode] = '變更交易或管理股票';
  for (const r of punish) if (active(r.DispositionPeriod)) out[r.Code] = '處置中';
  for (const r of disposal) if (active(r.DispositionPeriod)) out[r.SecuritiesCompanyCode] = '處置中';
  return Object.fromEntries(Object.entries(out).filter(([c]) => tw.isCommon(c)));
}
async function updateRestricted(date) {
  const urls = { punish: 'https://openapi.twse.com.tw/v1/announcement/punish', altered: 'https://openapi.twse.com.tw/v1/exchangeReport/TWT85U', disposal: 'https://www.tpex.org.tw/openapi/v1/tpex_disposal_information', cmode: 'https://www.tpex.org.tw/openapi/v1/tpex_cmode' };
  const got = {};
  try {
    for (const [k, u] of Object.entries(urls)) got[k] = await request(u, { timeout: 40000 });
    store.set('tw/restricted', { date, stocks: parseRestricted(got, date) });
  } catch (e) { return { ...store.get('tw/restricted', { date: null, stocks: {} }), error: e.message }; } // 四份缺一不可，失敗時沿用上次完整名單並在頁面標示
  return store.get('tw/restricted');
}

// ---------- 財報（年初累計）：seed 補本站開始收錄前的季別，之後由 tw-financials 逐季累積 ----------
let seed = null;
function finSeasons() {
  if (!seed) seed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'seed', 'tw-fin.json'), 'utf8')).seasons;
  const by = {};
  for (const [season, stocks] of Object.entries(seed)) for (const [code, [rev, gross, op, net, eps]] of Object.entries(stocks)) (by[code] ||= {})[season] = { rev, gross, op, net, eps };
  for (const k of store.list('tw/fin').slice(-9)) { const s = store.get(k); for (const [code, v] of Object.entries(s?.stocks || {})) (by[code] ||= {})[s.season] = v; }
  return by;
}

// 還原收盤：除權息日用參考價算漲跌；超過漲跌停幅度的跳動（減資、分割、新上市前 5 日）視為非交易因素，不計入報酬
function continuous(raw, dates, events = []) {
  const ev = new Map(events.map(e => [e.date, e])), out = [];
  let level = 1, prev = null;
  raw.forEach((c, i) => {
    if (c != null && prev != null) {
      const e = ev.get(dates[i]);
      const ref = e ? (prev - (e.cash || 0)) / (1 + (e.stockRatio || 0)) : prev;
      const r = c / ref;
      if (Math.abs(r - 1) <= 0.106) level *= r;
    }
    if (c != null) prev = c;
    out.push(prev == null ? null : level);
  });
  const k = prev / level; // 換算回最新收盤價的水準
  return out.filter(x => x != null).map(x => x * k);
}

function collect(hist) {
  const uni = store.get('tw/universe'), dates = hist.map(d => d.date), date = dates.at(-1);
  const fin = finSeasons(), val = valuation.valStats(), ex = store.get('tw/exdiv', {}), restricted = store.get('tw/restricted', { stocks: {} });
  const rev = {};
  for (const k of store.list('tw/revenue').slice(-7)) { const m = store.get(k); for (const mk of ['tse', 'otc']) for (const [c, r] of Object.entries(m?.[mk] || {})) (rev[c] ||= []).push({ month: m.month, ...r }); }
  // 營收最多容許落後兩個月（每月 10 日前公布上月），更舊代表公司停止公布
  const [y, m] = date.split('-').map(Number), t = y * 12 + m - 3, oldest = `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
  const consecutive = s => s.length === 6 && s.every((x, i) => !i || (() => { const [a, b] = s[i - 1].month.split('-').map(Number), [c, d] = x.month.split('-').map(Number); return c * 12 + d - a * 12 - b === 1; })());
  const instDays = store.list('tw/inst').map(k => store.get(k)).filter(d => d && d.d <= date).slice(-INST_DAYS), byDate = new Map(hist.map(d => [d.date, d]));
  let ratios = {}, marginDate = null;
  try { const r = margin.buildRanking({ asOf: date, limit: Infinity }); marginDate = r.date; ratios = Object.fromEntries(r.rows.map(x => [x.code, x.ratio])); } catch { const r = store.get('margin/ranking'); marginDate = r?.date || null; ratios = Object.fromEntries((r?.rows || []).map(x => [x.code, x.ratio])); }
  const stocks = (uni?.stocks || []).map(s => {
    const bars = hist.map(d => d.tse[s.code] || d.otc[s.code] || null);
    const live = bars.slice(-5).some(b => b?.close != null);
    const closes = continuous(bars.map(b => b?.close ?? null), dates, ex[s.code]);
    const series = (rev[s.code] || []).slice(-6);
    let f = 0, tr = 0, v = 0;
    for (const d of instDays) { const r = d.tse?.[s.code] || d.otc?.[s.code], b = byDate.get(d.d), x = b && (b.tse[s.code] || b.otc[s.code]); if (r) { f += r[0]; tr += r[1]; } v += (x?.volume || 0) / 1000; }
    const pv = val.stocks[s.code]?.pe;
    return { code: s.code, name: s.name, market: s.market, sector: s.industry, closes, close: bars.map(b => b?.close).filter(c => c != null).at(-1) ?? null,
      px: live ? G.priceFeatures(closes, bars.map(b => (b?.close || 0) * (b?.volume || 0))) : null,
      rev: consecutive(series) && series.at(-1).month >= oldest ? G.revFeatures(series) : null, fin: G.finFeatures(fin[s.code]),
      pe: pv?.v ?? null, pePct: pv?.pct ?? null, instAll: v ? (f + tr) / v : null, instTrust: v ? tr / v : null, instLots: [f, tr],
      restricted: restricted.stocks[s.code] || null, marginRatio: ratios[s.code] ?? null };
  });
  const idx = hist.map(d => d.indices?.tse?.close).filter(x => x != null), ma = idx.length >= 60 ? avg(idx.slice(-60)) : null;
  return { date, stocks, market: { close: idx.at(-1) ?? null, ma60: round(ma), dist: ma ? round((idx.at(-1) / ma - 1) * 100) : null, ok: ma == null || idx.at(-1) >= ma }, dates: { price: date, inst: instDays.at(-1)?.d || null, val: val.date, margin: marginDate, restricted: restricted.date } };
}

const slim = s => ({ code: s.code, name: s.name, market: s.market, sector: s.sector, close: s.close, rank: s.rank ?? null, score: round(s.score, 1), scores: s.scores ? Object.fromEntries(Object.entries(s.scores).map(([k, v]) => [k, Math.round(v)])) : null,
  revMonth: s.rev?.month ?? null, yoy3: round(s.rev?.yoy3, 1), accel: round(s.rev?.accel, 1), season: s.fin?.season ?? null, opGrowth: round(s.fin?.opGrowth, 1), qEps: round(s.fin?.qEps), qEpsLy: round(s.fin?.qEpsLy), gmChange: round(s.fin?.gmChange, 1),
  pe: s.pe, pePct: round(s.pePct, 0), instPct: s.instAll == null ? null : round(s.instAll * 100, 1), instLots: s.instLots, dist: round(s.px?.dist, 1), ret20: round(s.px?.ret20, 1), ret60: round(s.px?.ret60, 1), ready: G.entryReady(s) });

// 每晚：以「前一個交易日的名單」為起點更新，所以同一天重跑（資料陸續公布）結果不會重複累加
async function update() {
  const hist = tw.loadHistory(HISTORY);
  if (hist.length < 80) throw new Error(`股價歷史只有 ${hist.length} 日，至少需要 80 日`);
  const date = hist.at(-1).date;
  const rs = await updateRestricted(date);
  const c = collect(hist), { rows, rejected } = G.rank(c.stocks);
  if (rows.length < G.RULES.enterRank) throw new Error(`合格股票只有 ${rows.length} 檔，資料可能不完整，保留前一次名單`);
  const prevKey = store.list('tw/growth-days').filter(k => k.split('/').pop() < date).at(-1);
  const prev = prevKey ? store.get(prevKey) : null;
  const r = G.rebalance((prev?.members || []).map(m => m.code), rows, c.stocks, { marketOk: c.market.ok || !prev }); // 第一次建立名單不受大盤開關限制，頁面會標示大盤偏弱
  const since = new Map((prev?.members || []).map(m => [m.code, m]));
  const info = new Map(c.stocks.map(s => [s.code, s])), byRank = new Map(rows.map(x => [x.code, x]));
  // 進榜以來漲跌用還原收盤：每晚把當日漲跌乘進去
  const step = new Map((prev?.members || []).map(m => { const cl = info.get(m.code)?.closes || [], n = hist.filter(d => d.date > prev.date).length; return [m.code, cl.length > n ? cl.at(-1) / cl.at(-1 - n) : 1]; }));
  const growth = m => Math.round(m.g * (step.get(m.code) || 1) * 1e6) / 1e6;
  const members = r.members.map(code => (since.has(code) ? { ...since.get(code), g: growth(since.get(code)) } : { code, since: date, g: 1 }));
  const removed = r.removed.map(x => ({ ...x, name: info.get(x.code)?.name || x.code, since: since.get(x.code).since, ret: round((growth(since.get(x.code)) - 1) * 100, 1) }));
  store.set(`tw/growth-days/${date}`, { date, members, added: r.added, removed });
  const row = m => ({ ...slim(byRank.get(m.code) || info.get(m.code)), since: m.since, ret: round((m.g - 1) * 100, 1), isNew: !!prev && r.added.includes(m.code) });
  const inList = new Set(r.members);
  const recent = store.list('tw/growth-days').slice(-20).map(k => store.get(k)).filter(d => d.date <= date).reverse();
  store.set('tw/growth-latest', { date, updatedAt: new Date().toISOString(), first: !prev, market: c.market, dates: c.dates, restrictedError: rs.error || null, eligible: rows.length, total: c.stocks.length, rejected,
    members: members.map(row).sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999)), added: r.added, removed,
    bench: rows.filter(x => x.rank <= G.RULES.enterRank && !inList.has(x.code)).map(slim),
    history: recent.map(d => ({ date: d.date, count: d.members.length, added: d.added.map(x => [x, info.get(x)?.name || x]), removed: d.removed })) });
  return { date, members: members.length, added: r.added.length, removed: removed.length, eligible: rows.length, marketOk: c.market.ok };
}

function snapshot() {
  const x = store.get('tw/growth-latest');
  let backtest = null; try { backtest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'seed', 'growth-backtest.json'), 'utf8')); } catch { /* 尚未回測 */ }
  return { ready: !!x, ...(x || {}), weights: G.WEIGHTS, rules: G.RULES, filters: G.FILTERS, exits: G.EXITS, backtest, status: store.status('tw-growth') };
}

module.exports = { parseIncomeMops, parseRestricted, updateRestricted, finSeasons, continuous, update, snapshot };
