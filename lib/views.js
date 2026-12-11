'use strict';
// 組裝 API 回應：族群監控（台／日／美）
const store = require('./store');
const time = require('./time');
const radar = require('./radar');
const { pct } = require('./num');
const tw = require('../sources/tw');
const jp = require('../sources/jp');
const { WATCHLIST } = require('../sources/us');

const dailyCache = new Map();
function cached(key, version, fn) { const c = dailyCache.get(key); if (c && c.v === version) return c.data; const data = fn(); dailyCache.set(key, { v: version, data }); return data; }

function sourceMeta(market, live, jobName) {
  const st = store.status(jobName);
  const ms = time.marketState(market);
  return {
    marketState: ms.phase, marketOpen: ms.open, marketDate: ms.date,
    sourceTime: live?.sourceTime || null,           // 來源行情時間
    delayMinutes: live?.delayMinutes ?? null,        // 資料延遲
    fetchedAt: live?.fetchedAt || null,
    lastSuccess: st.lastSuccess || null,             // 最後成功更新
    lastError: st.lastError || null, lastErrorAt: st.lastErrorAt || null,
    refreshSeconds: { TW: 60, JP: 120, US: 120 }[market], // 刷新頻率（與延遲分開標示）
    source: live?.source || null,
  };
}

function twView({ period = 'day', exchange = 'all', mode = 'live' } = {}) {
  const uni = store.get('tw/universe');
  const hist = tw.loadHistory(66);
  if (!uni) return { market: 'TW', ready: false, reason: '台股名單尚未建立' };
  const version = `${uni.date}|${hist.at(-1)?.date}|${hist.length}`;
  const daily = cached('tw', version, () => tw.computeDaily(uni, hist).map(s => ({ ...s, sector: s.industry })));
  const live = store.get('tw/live');
  const liveDate = live?.sourceTime ? time.parts(new Date(live.sourceTime), time.ZONES.TW).date : null;
  const useLive = mode !== 'after' && !!live && (!hist.at(-1) || liveDate > hist.at(-1).date);
  let rows = radar.buildRows(daily, useLive ? live.quotes : [], { period, fraction: time.marketState('TW').open ? time.sessionFraction('TW') : 1, live: useLive });
  if (exchange !== 'all') rows = rows.filter(r => r.market === exchange);
  const summary = radar.summarize(rows);
  return { market: 'TW', ready: true, period, mode: useLive ? 'live' : 'after', scope: '上市＋上櫃普通股；不含 ETF、權證、特別股、TDR、興櫃', counts: uni.counts, universeDate: uni.date, historyDate: hist.at(-1)?.date || null, historyDays: hist.length, priceBasis: useLive ? '盤中延遲報價' : '最近官方收盤', ...sourceMeta('TW', live, 'tw-live'), missingCodes: live?.missingCodes || [], ...summary };
}

function jpView({ period = 'day', exchange = 'all', mode = 'live' } = {}) {
  const uni = store.get('jp/universe');
  if (!uni) return { market: 'JP', ready: false, reason: '日股名單尚未建立' };
  const hist = store.get('jp/history');
  const live = store.get('jp/live');
  const liveDate = live?.sourceTime ? time.parts(new Date(live.sourceTime), time.ZONES.JP).date : null;
  const daily = cached('jp', `${uni.date}|${hist?.fetchedAt}|${liveDate}`, () => jp.computeDaily(uni, hist, { todayIso: liveDate }));
  const useLive = mode !== 'after' && !!live;
  let rows = radar.buildRows(daily, useLive ? live.quotes : [], { period, fraction: time.marketState('JP').open ? time.sessionFraction('JP') : 1, live: useLive });
  if (exchange !== 'all') rows = rows.filter(r => r.market === exchange);
  return { market: 'JP', ready: true, period, mode: useLive ? 'live' : 'after', priceBasis: useLive ? '盤中延遲報價' : '最近收盤', scope: '東證 Prime、Standard、Growth 內國普通股；不含 ETF、ETN、REIT、PRO Market', counts: uni.counts, universeDate: uni.date, historyDate: daily.find(d => d.historyDate)?.historyDate || null, ...sourceMeta('JP', live, 'jp-live'), missingCodes: live?.missingCodes || [], ...radar.summarize(rows) };
}

function usView({ period = 'day' } = {}) {
  const live = store.get('us/live');
  const frac = time.marketState('US').open ? time.sessionFraction('US') : 1;
  const map = new Map((live?.stocks || []).map(s => [s.code, s]));
  const rows = WATCHLIST.map(w => {
    const s = map.get(w.code);
    const change = s ? s.returns[period] ?? null : null;
    const dayChange = s?.returns?.day ?? null;
    const volumeRatio = s?.volume != null && s?.avgVolume20 ? s.volume / frac / s.avgVolume20 : null;
    const candidate = dayChange != null && volumeRatio != null && dayChange >= 3 && volumeRatio >= 1.5;
    return { code: w.code, name: w.name, sector: w.sector, market: 'us', price: s?.price ?? null, previousClose: s?.previousClose ?? null, change, dayChange, volume: s?.volume ?? null, volumeRatio, candidate, tvSymbol: w.code };
  });
  const basis = period === 'day' ? '當日漲跌：最新價對前一日收盤' : `${period} 分鐘滾動報酬：最後一根 1 分 K 收盤對 ${period} 分鐘前 1 分 K 收盤`;
  return { market: 'US', ready: true, period, periodBasis: basis, scope: '六族群 60 檔觀察名單', total: WATCHLIST.length, ...sourceMeta('US', live, 'us-live'), missingCodes: live?.missingCodes || [], ...radar.summarize(rows) };
}

function marketView(m, opts) { return m === 'JP' ? jpView(opts) : m === 'US' ? usView(opts) : twView(opts); }

module.exports = { marketView, twView, jpView, usView };
