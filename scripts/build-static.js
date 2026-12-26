'use strict';
// 產生靜態網站（GitHub Pages 等免費主機）：把 API 結果預先算好寫成 JSON，族群計算與 Podcast 搜尋改在瀏覽器執行。
// 用法：node scripts/build-static.js [輸出目錄=dist]
const fs = require('fs');
const path = require('path');
const store = require('../lib/store');
const time = require('../lib/time');
const tw = require('../sources/tw');
const jp = require('../sources/jp');
const us = require('../sources/us');
const ii = require('../sources/indexImpact');
const margin = require('../sources/margin');
const fund = require('../sources/fundamentals');
const rotation = require('../sources/rotation');
const feed = require('../sources/feed');
const valuation = require('../sources/valuation');
const inst = require('../sources/inst');
const insider = require('../sources/insider');
const growth = require('../sources/growth');
const swing = require('../sources/swing');
const podcasts = require('../sources/podcasts');
const { toCsv } = require('../server');

const OUT = path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist'));
const PUB = path.join(__dirname, '..', 'public');
const r = (n, d = 4) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);

function write(rel, data) {
  const f = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof data === 'string' ? data : JSON.stringify(data));
}

function meta(market, live, job) {
  const st = store.status(job);
  return { sourceTime: live?.sourceTime || null, delayMinutes: live?.delayMinutes ?? null, fetchedAt: live?.fetchedAt || null, lastSuccess: st.lastSuccess || null, lastError: st.lastError || null, lastErrorAt: st.lastErrorAt || null, source: live?.source || null, missingCodes: live?.missingCodes || [] };
}
const compactDaily = d => ({ c: d.code, n: d.name, m: d.market, s: d.sector || d.industry, lc: r(d.lastClose), r1: r(d.returns[1]), r5: r(d.returns[5]), r20: r(d.returns[20]), r60: r(d.returns[60]), av: r(d.avgVolume20, 0), lv: d.lastVolume ?? null, avp: r(d.avgVolume20Prev, 0), h20: r(d.high20), h60: r(d.high60), m5: r(d.sma5), m20: r(d.sma20), m60: r(d.sma60) });
const compactQuote = q => [q.code, r(q.price), r(q.previousClose), q.volume ?? null];

function buildTW() {
  const uni = store.get('tw/universe'); if (!uni) return null;
  const hist = tw.loadHistory(66);
  const live = store.get('tw/live');
  const liveDate = live?.sourceTime ? time.parts(new Date(live.sourceTime), time.ZONES.TW).date : null;
  const liveNewer = !!live && (!hist.at(-1) || liveDate > hist.at(-1).date);
  const daily = tw.computeDaily(uni, hist).map(s => ({ ...s, sector: s.industry }));
  return { market: 'TW', scope: '上市＋上櫃普通股；不含 ETF、權證、特別股、TDR、興櫃', counts: uni.counts, universeDate: uni.date, historyDate: hist.at(-1)?.date || null, historyDays: hist.length, liveNewer, ...meta('TW', live, 'tw-live'), daily: daily.map(compactDaily), quotes: liveNewer ? live.quotes.map(compactQuote) : [] };
}
function buildJP() {
  const uni = store.get('jp/universe'); if (!uni) return null;
  const hist = store.get('jp/history');
  const live = store.get('jp/live');
  const liveDate = live?.sourceTime ? time.parts(new Date(live.sourceTime), time.ZONES.JP).date : null;
  const daily = jp.computeDaily(uni, hist, { todayIso: liveDate });
  return { market: 'JP', scope: '東證 Prime、Standard、Growth 內國普通股；不含 ETF、ETN、REIT、PRO Market', counts: uni.counts, universeDate: uni.date, historyDate: daily.find(d => d.historyDate)?.historyDate || null, liveNewer: !!live, ...meta('JP', live, 'jp-live'), daily: daily.map(compactDaily), quotes: (live?.quotes || []).map(compactQuote) };
}
function buildUS() {
  const live = store.get('us/live');
  const daily = store.get('us/daily', { history: {} });
  const sma = (code, n) => { const h = daily.history?.[code] || []; return h.length >= n ? r(h.slice(-n).reduce((a, b) => a + b[1], 0) / n) : null; };
  const hi = (code, n) => { const h = (daily.history?.[code] || []).slice(-n - 1, -1).map(b => b[3]).filter(v => v != null); return h.length ? Math.max(...h) : null; };
  const ret = (code, n) => { const h = daily.history?.[code] || []; return h.length > n ? r((h.at(-1)[1] / h.at(-1 - n)[1] - 1) * 100) : null; };
  return { market: 'US', scope: '六族群 60 檔觀察名單', watchlist: us.WATCHLIST, ...meta('US', live, 'us-live'), returnsBasis: live?.returnsBasis || null,
    stocks: (live?.stocks || []).map(s => ({ code: s.code, price: r(s.price), previousClose: r(s.previousClose), volume: s.volume, avgVolume20: r(s.avgVolume20, 0), returns: Object.fromEntries(Object.entries(s.returns).map(([k, v]) => [k, r(v)])), marketTime: s.marketTime, m5: sma(s.code, 5), m20: sma(s.code, 20), m60: sma(s.code, 60), h20: hi(s.code, 20), h60: hi(s.code, 60), r5: ret(s.code, 5), r20: ret(s.code, 20), r60: ret(s.code, 60) })) };
}

function build() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of fs.readdirSync(PUB)) fs.copyFileSync(path.join(PUB, f), path.join(OUT, f));
  // 靜態模式旗標與相對路徑（GitHub Pages 會放在 /<repo>/ 底下）
  let html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  // 加上版本參數，避免瀏覽器沿用舊的 app.js／style.css
  const ver = require('crypto').createHash('sha1').update(['app.js', 'stock.js', 'growth.js', 'swing-core.js', 'swing.js', 'style.css', 'radar-core.js'].map(f => fs.readFileSync(path.join(PUB, f))).join('')).digest('hex').slice(0, 10);
  html = html.replace('href="/style.css"', `href="style.css?v=${ver}"`).replace('<script src="/stock.js"></script>\n<script src="/growth.js"></script>\n<script src="/swing-core.js"></script>\n<script src="/swing.js"></script>\n<script src="/app.js"></script>', `<script>window.RADAR_STATIC=true</script><script src="radar-core.js?v=${ver}"></script><script src="stock.js?v=${ver}"></script><script src="growth.js?v=${ver}"></script><script src="swing-core.js?v=${ver}"></script><script src="swing.js?v=${ver}"></script><script src="app.js?v=${ver}"></script>`);
  write('index.html', html);
  write('.nojekyll', '');
  const sizes = {};
  for (const [m, fn] of [['TW', buildTW], ['JP', buildJP], ['US', buildUS]]) {
    const d = fn(); if (!d) continue;
    write(`api/market-${m}.json`, d); sizes[m] = JSON.stringify(d).length;
    write(`api/index-impact-${m}.json`, { market: m, indices: ii.snapshot(m) });
  }
  const n = store.get('news/state', { items: [], sources: {} });
  write('api/news.json', { items: n.items.slice(0, 80), sources: n.sources, fetchedAt: n.fetchedAt || null, translation: n.translation || null, lastSuccess: store.status('news').lastSuccess || null });
  // 公告（台股，供個股資訊）
  const ann = {};
  for (const k of ['tw/announcements-tse', 'tw/announcements-otc']) for (const a of store.get(k)?.rows || []) (ann[a.code] = ann[a.code] || []).push(a);
  write('api/announcements-TW.json', ann);
  // 盤後
  write('api/margin-totals.json', { rows: margin.totalsTable(60), unit: '億元', basis: '證交所「融資金額(仟元)」今日餘額＋櫃買中心「融資金(仟元)」資餘額；兩市場皆有值才合計', status: store.status('margin-totals') });
  write('api/margin-series.json', { series: Object.keys(margin.SERIES).map(id => margin.getSeries(id)) });
  for (const id of Object.keys(margin.SERIES)) write(`api/margin-series-${id}.csv`, toCsv(margin.getSeries(id).points, [['date', 'date'], ['value', 'value']]));
  write('api/margin-totals.csv', toCsv(margin.totalsTable(400), [['date', '日期'], ['twse', '上市融資餘額(億)'], ['tpex', '上櫃融資餘額(億)'], ['total', '合計(億)'], ['change', '較前一交易日(億)']]));
  const rot = rotation.snapshot();
  write('api/rotation.json', rot);
  write('api/growth.json', growth.snapshot());
  for (const m of ['TW', 'JP', 'US']) write(`api/swing-${m}.json`, swing.snapshot(m));
  { const u = store.get('tw/universe'); write('api/stocks.json', (u?.stocks || []).map(s => [s.code, s.name, s.industry, s.market])); } // 個股查詢的代號／名稱清單
  write('api/feed.json', feed.build({ fundamentals: { revStats: fund.revenueStats(), tdcc: fund.tdccStats() }, rotation: rot }));
  { // 月營收與集保：總表＋每檔明細
    const snap = fund.snapshot();
    const rd = v => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);
    write('api/fundamentals.json', { ...snap, rows: snap.rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, rd(v)]))), sectors: snap.sectors.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, rd(v)]))) });
    const rs = fund.revenueStats(), ts = fund.tdccStats(), vs = valuation.valStats(), is = inst.instStats(), ins = insider.stats();
    const secs = new Map(snap.sectors.map(x => [x.name, x]));
    const r2 = a => a.map(v => (typeof v === 'number' ? Math.round(v * 100) / 100 : v));
    const roundVal = v => v && { ...Object.fromEntries(['pe', 'dy', 'pb'].map(k => [k, Object.fromEntries(Object.entries(v[k]).map(([a, b]) => [a, rd(b)]))])), history: v.history.map(r2) };
    for (const r of snap.rows) {
      const sec = secs.get(r.sector);
      write(`api/fund/${r.code}.json`, { revenue: rs.stocks[r.code] || null, tdcc: ts.stocks[r.code] || null, fin: feed.finFor(r.code), val: roundVal(vs.stocks[r.code]), inst: is.stocks[r.code] || null, insider: ins.stocks[r.code] ? Object.fromEntries(Object.entries(ins.stocks[r.code]).map(([k, v]) => [k, rd(v)])) : null,
        peer: sec ? { sector: sec.name, count: sec.count, peMedian: rd(sec.peMedian), pbMedian: rd(sec.pbMedian), dyMedian: rd(sec.dyMedian) } : null });
    }
  }
  const rk = store.get('margin/ranking') || { rows: [] };
  write('api/margin-ranking.json', { ...rk, log: store.get('margin/ranking-log', []).slice(0, 20), status: store.status('margin-ranking'), note: '個股推估維持率＝收盤價／（推估融資成本×融資成數），與券商整戶擔保維持率（整戶擔保品市值／整戶融資金額）不同，僅供參考' });
  write('api/margin-ranking.csv', toCsv(rk.rows.map(x => ({ ...x, date: rk.date })), ['date', 'code', 'name', 'ratio', 'close', 'cost', 'balance', 'change1', 'change20', 'industry'].map(k => [k, k])));
  // Podcast：清單、單集、搜尋片段（瀏覽器端搜尋）
  const list = podcasts.list('all');
  write('api/podcasts.json', list);
  const eps = podcasts.load();
  for (const e of eps) write(`api/episodes/${encodeURIComponent(e.id)}.json`, e);
  write('api/podcast-search.json', { aliases: podcasts.ALIASES, segments: podcasts.buildIndex(eps).map(s => ({ id: s.ep.id, k: s.kind, sec: s.sectionId || null, t: s.time, x: s.text })) });
  const cfg = require('../lib/config'); const imgDir = path.join(cfg.podcastDir || path.join(cfg.dataDir, 'podcasts'), 'images');
  if (fs.existsSync(imgDir)) for (const f of fs.readdirSync(imgDir)) { fs.mkdirSync(path.join(OUT, 'podcast-images'), { recursive: true }); fs.copyFileSync(path.join(imgDir, f), path.join(OUT, 'podcast-images', f)); }
  write('api/status.json', { status: store.get('meta/status', {}), log: store.get('meta/job-log', []).slice(0, 200), builtAt: new Date().toISOString() });
  return { out: OUT, sizes, episodes: eps.length };
}

if (require.main === module) console.log(JSON.stringify(build()));
module.exports = { build };
