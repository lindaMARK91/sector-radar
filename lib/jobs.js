'use strict';
// 雲端排程：程序內排程器（無訪客也會執行），並提供 /api/admin/run/:job 給外部排程器（Cloud Scheduler / GitHub Actions）備援觸發。
const store = require('./store');
const time = require('./time');
const tw = require('../sources/tw');
const jp = require('../sources/jp');
const us = require('../sources/us');
const news = require('../sources/news');
const margin = require('../sources/margin');
const ii = require('../sources/indexImpact');
const fund = require('../sources/fundamentals');
const feed = require('../sources/feed');
const valuation = require('../sources/valuation');
const inst = require('../sources/inst');
const insider = require('../sources/insider');
const growth = require('../sources/growth');
const swing = require('../sources/swing');

const JOBS = {
  'tw-universe': { run: () => tw.updateUniverse().then(u => ({ count: u.stocks.length })), spec: { zone: 'TW', weekdays: true, at: ['07:30'] }, needs: () => !store.get('tw/universe') },
  'tw-history': { run: () => tw.updateHistory(), spec: { zone: 'TW', weekdays: true, at: ['14:30', '16:00'], retries: ['17:00'] }, needs: () => store.list('tw/daily').length < 61 },
  'tw-live': { run: () => tw.updateLive().then(l => ({ quotes: l.quotes.length, missing: l.missingCodes.length })), spec: { zone: 'TW', weekdays: true, every: 60, between: ['08:58', '13:40'], at: ['13:45'] }, needs: () => !store.get('tw/live') },
  'jp-universe': { run: () => jp.updateUniverse().then(u => ({ count: u.total })), spec: { zone: 'JP', weekdays: true, at: ['07:00'], monthly: true }, needs: () => !store.get('jp/universe') },
  'jp-history': { run: () => jp.updateHistory(), spec: { zone: 'JP', weekdays: true, at: ['16:30'] }, needs: () => !store.get('jp/history') },
  'jp-live': { run: () => jp.updateLive().then(l => ({ quotes: l.quotes.length })), spec: { zone: 'JP', weekdays: true, every: 120, between: ['08:58', '15:40'], at: ['15:50'] }, needs: () => !store.get('jp/live') },
  'us-daily': { run: () => us.updateDaily(), spec: { zone: 'US', weekdays: true, at: ['17:00'] }, needs: () => !Object.values(store.get('us/daily')?.history || {}).some(h => h.length >= 70) }, // 舊資料只有 3 個月，判斷不了季線方向，重抓一次
  'us-live': { run: () => us.updateLive().then(l => ({ stocks: l.stocks.length })), spec: { zone: 'US', weekdays: true, every: 120, between: ['09:28', '16:10'], at: ['16:20'] }, needs: () => !store.get('us/live') },
  'index-jp-baskets': { run: () => ii.updateJpBaskets(), spec: { zone: 'JP', weekdays: true, at: ['08:30'] }, needs: () => !store.get('index/jp-baskets') },
  'index-us-holdings': { run: () => ii.updateUsHoldings(), spec: { zone: 'US', weekdays: true, at: ['08:00'] }, needs: () => !store.get('index/us-holdings') },
  'index-us-quotes': { run: () => ii.updateUsQuotes(), spec: { zone: 'US', weekdays: true, every: 180, between: ['09:28', '16:10'], at: ['16:20'] }, needs: () => !store.get('index/us-quotes') },
  'swing-jp': { run: () => swing.updateIndex('JP'), spec: { zone: 'JP', weekdays: true, at: ['16:40'], retries: ['17:30', '19:00'] }, needs: () => !store.get('index/swing-jp') },
  'swing-us': { run: () => swing.updateIndex('US'), spec: { zone: 'US', weekdays: true, at: ['17:10'], retries: ['18:00', '19:30'] }, needs: () => !store.get('index/swing-us') },
  'news': { run: () => news.update(), spec: { every: 180 } },
  'tw-revenue': { run: () => fund.updateRevenue(), spec: { zone: 'TW', at: ['08:30', '18:10'] }, needs: () => store.list('tw/revenue').length < 30 },
  'tw-tdcc': { run: () => fund.updateTdcc(), spec: { zone: 'TW', at: ['10:00', '20:30'] }, needs: () => !store.list('tw/tdcc').length },
  'tw-announce': { run: () => feed.updateAnnouncements(), spec: { zone: 'TW', every: 1200, between: ['07:00', '23:50'] } },
  'tw-financials': { run: () => feed.updateFinancials(), spec: { zone: 'TW', at: ['07:40', '19:40'] }, needs: () => { const k = store.list('tw/fin').at(-1); return !k || !Object.values(store.get(k)?.stocks || {}).some(v => v.bs); } }, // 缺資產負債表時補抓
  'tw-valuation': { run: () => valuation.updateValuation({ maxBackfill: time.marketState('TW').open ? 6 : 25 }), /* 盤中少量回補，避免拖慢盤中報價更新 */ spec: { zone: 'TW', weekdays: true, at: ['16:30'], retries: ['17:30', '19:00', '21:40'] }, needs: () => valuation.weeksCovered() < valuation.HIST_WEEKS - 4 },
  'tw-inst': { run: () => inst.updateInst(), spec: { zone: 'TW', weekdays: true, at: ['16:40'], retries: ['17:30', '18:45', '20:15', '22:00'] }, needs: () => store.list('tw/inst').length < 20 },
  'tw-insider': { run: () => insider.update(), spec: { zone: 'TW', at: ['09:20', '20:50'] }, needs: () => !store.list('tw/insider').length },
  'margin-totals': { run: () => margin.jobTotals(), spec: { zone: 'TW', weekdays: true, at: ['21:00'], retries: ['21:30', '22:00', '22:30', '23:30'] } },
  'margin-ranking': { run: () => margin.jobRanking(), spec: { zone: 'TW', weekdays: true, at: ['18:30'], retries: ['19:30', '20:30', '21:15', '22:00', '23:00'] } },
  // 放在最後：同一輪先更新股價、法人、估值、融資，再重算名單；19:10 先出初版，之後隨融資與補查資料重算同一天
  'tw-growth': { run: () => growth.update(), spec: { zone: 'TW', weekdays: true, at: ['19:10', '21:45', '23:15'] }, needs: () => !store.get('tw/growth-latest') && store.list('tw/daily').length >= 80 },
};

const running = new Set();

async function runJob(name, trigger = 'manual') {
  const job = JOBS[name];
  if (!job) throw new Error(`未知工作 ${name}`);
  if (running.has(name)) return { name, skipped: '執行中' };
  running.add(name);
  const started = Date.now();
  try {
    const result = await job.run();
    store.status(name, { lastSuccess: new Date().toISOString(), lastError: null, lastResult: result, nextAllowedAt: null });
    store.logRun({ job: name, trigger, ok: true, ms: Date.now() - started, result });
    return { name, ok: true, result };
  } catch (e) {
    const patch = { lastError: e.message, lastErrorAt: new Date().toISOString() };
    if (e.retryAfterMs) patch.nextAllowedAt = new Date(Date.now() + e.retryAfterMs).toISOString(); // 尊重來源退避
    store.status(name, patch);
    store.logRun({ job: name, trigger, ok: false, ms: Date.now() - started, error: e.message, retry: !!e.retry });
    return { name, ok: false, error: e.message };
  } finally { running.delete(name); }
}

// 判斷是否到期
function due(name, now = new Date()) {
  const { spec, needs } = JOBS[name];
  const st = store.status(name);
  if (st.nextAllowedAt && Date.parse(st.nextAllowedAt) > now.getTime()) return null;
  if (needs && needs() && (!st.lastErrorAt || now - Date.parse(st.lastErrorAt) > 10 * 60000)) return 'bootstrap';
  const p = spec.zone ? time.parts(now, time.ZONES[spec.zone]) : null;
  if (spec.weekdays && p && ['Sat', 'Sun'].includes(p.weekday)) return null;
  const hm = p ? p.time.slice(0, 5) : null;
  if (spec.every) {
    const inWindow = !spec.between || (hm >= spec.between[0] && hm <= spec.between[1]);
    const lastRun = Math.max(Date.parse(st.lastSuccess || 0) || 0, Date.parse(st.lastErrorAt || 0) || 0);
    if (inWindow && now - lastRun >= spec.every * 1000) return 'interval';
  }
  if ((spec.at || spec.retries) && p) {
    const slotState = store.get('meta/slots', {});
    const key = `${name}:${p.date}`;
    const done = slotState[key] || { attempted: [], success: false };
    if (spec.monthly && p.date.slice(8) > '07' && store.get(name === 'jp-universe' ? 'jp/universe' : 'tw/universe')) return null;
    const pendingAt = (spec.at || []).filter(s => s <= hm && !done.attempted.includes(s));
    const pendingRetry = (spec.retries || []).filter(s => s <= hm && !done.attempted.includes(s));
    let reason = null;
    if (pendingAt.length) reason = 'slot:' + pendingAt.at(-1);
    else if (pendingRetry.length && !done.success) reason = 'retry:' + pendingRetry.at(-1); // 未公布或失敗時補查
    if (!pendingAt.length && !pendingRetry.length) return null;
    done.attempted.push(...pendingAt, ...pendingRetry);
    slotState[key] = done;
    const oldest = time.recentWeekdays(5, now).at(-1);
    for (const k of Object.keys(slotState)) if (k.split(':').pop() < oldest) delete slotState[k];
    store.set('meta/slots', slotState);
    return reason;
  }
  return null;
}

function markSlotSuccess(name, now = new Date()) {
  const spec = JOBS[name].spec;
  if (!spec.zone) return;
  const p = time.parts(now, time.ZONES[spec.zone]);
  const s = store.get('meta/slots', {});
  const k = `${name}:${p.date}`;
  s[k] = { ...(s[k] || { attempted: [] }), success: true };
  store.set('meta/slots', s);
}

let timer = null;
function start({ intervalMs = 30000 } = {}) {
  const tick = async () => {
    for (const name of Object.keys(JOBS)) {
      const why = due(name);
      if (!why) continue;
      runJob(name, `schedule(${why})`).then(r => { if (r.ok) markSlotSuccess(name); });
    }
  };
  tick();
  timer = setInterval(tick, intervalMs);
  return () => clearInterval(timer);
}

module.exports = { JOBS, runJob, due, start, markSlotSuccess };
