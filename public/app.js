'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DASH = '—';
const fmt = (n, d = 2) => (n == null || !Number.isFinite(n) ? DASH : n.toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d }));
const sgn = (n, d = 2, unit = '%') => (n == null || !Number.isFinite(n) ? DASH : (n > 0 ? '+' : '') + fmt(n, d) + unit);
const cls = n => (n == null ? 'flat' : n > 0 ? 'up' : n < 0 ? 'down' : 'flat');
const MARKETS = {
  TW: { zone: 'Asia/Taipei', name: '台股', clock: '台灣時間', periods: [['day', '當日'], ['5', '5 日'], ['20', '20 日'], ['60', '60 日']], exchanges: [['all', '上市＋上櫃'], ['tse', '上市'], ['otc', '上櫃']], refresh: 60000 },
  JP: { zone: 'Asia/Tokyo', name: '日股', clock: '日本時間', periods: [['day', '當日'], ['5', '5 日'], ['20', '20 日'], ['60', '60 日']], exchanges: [['all', 'Prime＋Standard＋Growth'], ['prime', 'Prime'], ['standard', 'Standard'], ['growth', 'Growth']], refresh: 120000 },
  US: { zone: 'America/New_York', name: '美股', clock: '美東時間', periods: [['day', '當日'], ['5', '5 分'], ['15', '15 分'], ['30', '30 分'], ['60', '60 分']], exchanges: null, refresh: 120000 },
};
const state = { market: 'TW', view: 'monitor', period: 'day', mode: 'live', exchange: 'all', sector: 'all', limit: 80, display: 'board', rank: 'change', sort: null, data: null, impact: null, expanded: new Set(), explain: false };
const tFmt = (iso, zone, withDate = true) => { if (!iso) return DASH; const d = new Date(iso); return d.toLocaleString('zh-TW', { timeZone: zone || MARKETS[state.market].zone, hour12: false, ...(withDate ? { month: '2-digit', day: '2-digit' } : {}), hour: '2-digit', minute: '2-digit', second: '2-digit' }); };
const ago = iso => { if (!iso) return DASH; const s = (Date.now() - Date.parse(iso)) / 1000; return s < 90 ? `${Math.round(s)} 秒前` : s < 5400 ? `${Math.round(s / 60)} 分鐘前` : s < 172800 ? `${Math.round(s / 3600)} 小時前` : `${Math.round(s / 86400)} 天前`; };
const STATIC = !!window.RADAR_STATIC; // 免費靜態網站模式：資料由排程預先產生，計算在瀏覽器執行
async function api(path) {
  if (STATIC) return StaticApi.route(path);
  const r = await fetch(path); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`); return r.json();
}
const csvUrl = (name, id) => STATIC ? `api/margin-${name}${id ? '-' + id : ''}.csv` : `/api/margin/${name}.csv${id ? '?id=' + id : ''}`;
const imgUrl = src => { const n = src.replace(/^\/?(podcast-images\/)?/, ''); return (STATIC ? 'podcast-images/' : '/podcast-images/') + n; };

/* ---------- 靜態模式資料轉接 ---------- */
const StaticApi = {
  cache: {},
  get(f, maxAge = 60000) {
    const c = this.cache[f];
    if (!c || Date.now() - c.t > maxAge) this.cache[f] = { t: Date.now(), p: fetch('api/' + f, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(`資料檔 ${f} 不存在（HTTP ${r.status}）`); return r.json(); }) };
    return this.cache[f].p;
  },
  expand(d) { return { code: d.c, name: d.n, market: d.m, sector: d.s, lastClose: d.lc, returns: { 1: d.r1, 5: d.r5, 20: d.r20, 60: d.r60 }, avgVolume20: d.av, lastVolume: d.lv, avgVolume20Prev: d.avp, high20: d.h20, high60: d.h60, sma5: d.m5, sma20: d.m20, sma60: d.m60 }; },
  async market(m, { period = 'day', exchange = 'all', mode = 'live' } = {}) {
    const d = await this.get(`market-${m}.json`);
    const open = Radar.isOpen(m);
    const base = { market: m, ready: true, period, scope: d.scope, sourceTime: d.sourceTime, delayMinutes: d.delayMinutes, lastSuccess: d.lastSuccess, lastError: d.lastError, lastErrorAt: d.lastErrorAt, refreshSeconds: 600, marketOpen: open, missingCodes: d.missingCodes || [], staticSite: true };
    if (m === 'US') {
      const map = new Map(d.stocks.map(s => [s.code, s]));
      const frac = open ? Radar.sessionFraction('US') : 1;
      const rows = d.watchlist.map(w => {
        const s = map.get(w.code);
        const dayChange = s?.returns?.day ?? null;
        const volumeRatio = s?.volume != null && s?.avgVolume20 ? s.volume / frac / s.avgVolume20 : null;
        return { code: w.code, name: w.name, sector: w.sector, market: 'us', price: s?.price ?? null, previousClose: s?.previousClose ?? null, change: s ? s.returns[period] ?? null : null, dayChange, volume: s?.volume ?? null, volumeRatio, candidate: dayChange != null && volumeRatio != null && dayChange >= 3 && volumeRatio >= 1.5 };
      });
      return { ...base, total: d.watchlist.length, periodBasis: period === 'day' ? '當日漲跌：最新價對前一日收盤' : `${period} 分鐘滾動報酬：最後一根 1 分 K 收盤對 ${period} 分鐘前 1 分 K 收盤`, ...Radar.summarize(rows) };
    }
    const daily = d.daily.map(x => this.expand(x));
    const quotes = d.quotes.map(([code, price, previousClose, volume]) => ({ code, price, previousClose, volume }));
    const useLive = mode !== 'after' && quotes.length > 0;
    let rows = Radar.buildRows(daily, useLive ? quotes : [], { period, fraction: open ? Radar.sessionFraction(m) : 1, live: useLive });
    if (exchange !== 'all') rows = rows.filter(r => r.market === exchange);
    return { ...base, mode: useLive ? 'live' : 'after', counts: d.counts, universeDate: d.universeDate, historyDate: d.historyDate, historyDays: d.historyDays, priceBasis: useLive ? '盤中延遲報價' : '最近官方收盤', ...Radar.summarize(rows) };
  },
  async insight(m, code) {
    const v = await this.market(m, { period: 'day' });
    const d = await this.get(`market-${m}.json`);
    const all = v.sectors.flatMap(s => s.members);
    const row = all.find(r => r.code === code);
    if (!row) throw new Error('找不到此代號');
    const x = m === 'US' ? d.stocks.find(s => s.code === code) || {} : this.expand(d.daily.find(s => s.c === code));
    const price = row.price;
    const p = (a, b) => (a != null && b ? (a / b - 1) * 100 : null);
    const sorted = (v.sectors.find(s => s.name === row.sector)?.members || []).filter(r => r.change != null);
    const news = (await this.get('news.json')).items.filter(i => [row.name, code].some(k => k && String(k).length >= 2 && (i.title + (i.originalTitle || '')).includes(k))).slice(0, 8);
    let announcements = { items: [], note: '此市場未接公告來源' };
    if (m === 'TW') { const a = await this.get('announcements-TW.json').catch(() => ({})); announcements = { items: (a[code] || []).slice(0, 10), source: '證交所／櫃買中心重大訊息' }; }
    const sym = m === 'TW' ? `${code}.${row.market === 'otc' ? 'TWO' : 'TW'}` : m === 'JP' ? `${code}.T` : code;
    return {
      market: m, code, name: row.name, symbol: sym, staticSite: true,
      quote: { price, previousClose: row.previousClose, dayChange: row.dayChange, marketTime: v.sourceTime },
      technical: { sma5: x.sma5 ?? x.m5, sma20: x.sma20 ?? x.m20, sma60: x.sma60 ?? x.m60, high20: x.high20 ?? x.h20, high60: x.high60 ?? x.h60, distance20: p(price, x.high20 ?? x.h20), distance60: p(price, x.high60 ?? x.h60), breakout20: (x.high20 ?? x.h20) != null && price > (x.high20 ?? x.h20), breakout60: (x.high60 ?? x.h60) != null && price > (x.high60 ?? x.h60), return5: x.returns?.[5] ?? x.r5, return20: x.returns?.[20] ?? x.r20, return60: x.returns?.[60] ?? x.r60 },
      volumeRatio: row.volumeRatio,
      sectorRank: { rank: sorted.sort((a, b) => b.change - a.change).findIndex(r => r.code === code) + 1 || null, of: sorted.length, sector: row.sector },
      relative: { dayChange: row.dayChange, marketAverage: v.marketAverage, vsMarket: row.dayChange != null && v.marketAverage != null ? row.dayChange - v.marketAverage : null },
      news, newsMatch: '公司名稱／代號比對跑馬燈新聞；相關消息不代表漲跌原因', announcements, sources: { intraday: { source: '排程快照' } }, fetchedAt: v.lastSuccess,
    };
  },
  async search(q, show, scope) {
    const idx = await this.get('podcast-search.json', 3600000);
    const eps = (await this.get('podcasts.json', 3600000)).episodes;
    const meta = new Map(eps.map(e => [e.id, e]));
    const fold = s => String(s || '').normalize('NFKC').toLowerCase();
    const groups = fold(q).split(/\s+/).filter(Boolean).map(t => { const g = idx.aliases.find(g => g.some(a => fold(a) === t || (t.length >= 2 && fold(a).includes(t) && fold(a).length <= t.length + 2))); return g ? [...new Set([t, ...g.map(fold)])] : [t]; });
    const results = [];
    for (const s of idx.segments) {
      const e = meta.get(s.id); if (!e) continue;
      if (show !== 'all' && e.showId !== show) continue;
      if (scope === 'transcript' && s.k !== '逐字稿') continue;
      if (scope === 'notes' && s.k === '逐字稿') continue;
      const f = fold(s.x); let hit = null, ok = true;
      for (const g of groups) { const t = g.find(x => f.includes(x)); if (!t) { ok = false; break; } hit = hit || t; }
      if (!ok || !groups.length) continue;
      const i = f.indexOf(hit), a = Math.max(0, i - 30), b = Math.min(s.x.length, i + hit.length + 50);
      results.push({ episodeId: e.id, showId: e.showId, showName: e.showName, episodeLabel: e.episodeLabel, title: e.title, date: e.date, kind: s.k, sectionId: s.sec, time: s.t, snippet: { before: (a ? '…' : '') + s.x.slice(a, i), hit: s.x.slice(i, i + hit.length), after: s.x.slice(i + hit.length, b) + (b < s.x.length ? '…' : '') } });
    }
    return { query: q, expanded: groups, total: results.length, results: results.slice(0, 50) };
  },
  async route(path) {
    const u = new URL(path, 'http://x'); const q = Object.fromEntries(u.searchParams); const p = u.pathname;
    if (p === '/api/market') return this.market(q.m || 'TW', q);
    if (p === '/api/index-impact') return this.get(`index-impact-${q.m || 'TW'}.json`);
    if (p === '/api/news') return this.get('news.json');
    if (p === '/api/stock-insight') return this.insight(q.market || 'TW', q.code);
    if (p === '/api/podcasts') return this.get('podcasts.json', 3600000);
    if (p === '/api/podcasts/search') return this.search(q.q || '', q.show || 'all', q.scope || 'all');
    if (p.startsWith('/api/podcasts/episode/')) return this.get(`episodes/${p.split('/').pop()}.json`, 3600000);
    if (p === '/api/rotation') return this.get('rotation.json');
    if (p === '/api/feed') return this.get('feed.json');
    if (p === '/api/stocks') return this.get('stocks.json', 3600000);
    if (p === '/api/fundamentals') return this.get('fundamentals.json');
    if (p === '/api/fundamentals/stock') return this.get(`fund/${q.code}.json`).catch(() => ({ revenue: null, tdcc: null }));
    if (p === '/api/margin/totals') return this.get('margin-totals.json');
    if (p === '/api/margin/series') return this.get('margin-series.json');
    if (p === '/api/margin/ranking') return this.get('margin-ranking.json');
    throw new Error('靜態網站不支援此功能');
  },
};

/* ---------- 時鐘 ---------- */
function tickClock() {
  const m = MARKETS[state.market];
  $('clock').textContent = new Date().toLocaleTimeString('zh-TW', { timeZone: m.zone, hour12: false });
  $('clockZone').textContent = `${new Date().toLocaleDateString('zh-TW', { timeZone: m.zone })} · ${m.clock}`;
}
setInterval(tickClock, 250);

/* ---------- 跑馬燈 ---------- */
let tickerSig = '';
async function loadNews() {
  try {
    const n = await api('/api/news');
    const items = n.items.slice(0, 40);
    const sig = items.map(i => i.id).join('|');
    if (sig !== tickerSig) {
      tickerSig = sig;
      $('tickerTrack').innerHTML = items.length ? items.map(i => `<span class="item"><span class="src">${esc(i.source)}</span><a href="${esc(i.url)}" target="_blank" rel="noopener" title="${esc(i.originalTitle)}">${esc(i.title)}</a>${i.lang && i.lang !== 'zh-TW' && i.lang !== 'zh-CN' && !i.translated ? ' <span class="when">（原文，未翻譯）</span>' : ''}<span class="when">${new Date(i.publishedAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span></span>`).join('') : '<span class="item">目前沒有新聞</span>';
      $('tickerTrack').style.setProperty('--dur', Math.max(60, items.length * 9) + 's');
    }
    const down = Object.entries(n.sources || {}).filter(([, s]) => s.error && !s.skipped);
    $('tickerHealth').innerHTML = down.length ? down.map(([, s]) => `${esc(s.name)} 中斷 · 最後成功 ${s.lastSuccess ? tFmt(s.lastSuccess, 'Asia/Taipei') : DASH}`).join('；') : (n.lastSuccess ? `更新 ${ago(n.lastSuccess)}` : '');
    $('tickerHealth').title = Object.values(n.sources || {}).map(s => `${s.name}：${s.error ? '失敗（' + s.error + '）' : '正常'}；最後成功 ${s.lastSuccess || DASH}`).join('\n');
  } catch (e) { $('tickerHealth').textContent = '新聞服務中斷'; }
}
$('tickerPause').onclick = () => { const p = $('ticker').classList.toggle('paused'); $('tickerPause').textContent = p ? '繼續' : '暫停'; $('tickerPause').setAttribute('aria-pressed', p); };

/* ---------- 導覽 ---------- */
function setView(v) {
  state.view = v;
  $('viewMonitor').classList.toggle('hidden', v !== 'monitor');
  $('viewPodcast').classList.toggle('hidden', v !== 'podcast');
  $('viewPost').classList.toggle('hidden', v !== 'post');
  $('viewRot').classList.toggle('hidden', v !== 'rotation');
  $('viewFeed').classList.toggle('hidden', v !== 'feed');
  $('viewStock').classList.toggle('hidden', v !== 'stock');
  $('btnStock').classList.toggle('on', v === 'stock');
  if (v === 'stock') StockPage.open();
  $('btnFeed').classList.toggle('on', v === 'feed');
  if (v === 'feed') Feed.open();
  $('btnRot').classList.toggle('on', v === 'rotation');
  if (v === 'rotation') Rotation.open();
  $('btnPodcast').classList.toggle('on', v === 'podcast');
  $('btnPost').classList.toggle('on', v === 'post');
  if (v === 'podcast') Podcast.open();
  if (v === 'post') Post.open();
  history.replaceState(null, '', v === 'monitor' ? `#${state.market}` : v === 'stock' && StockPage.code ? `#stock/${StockPage.code}` : `#${v}`);
}
$('btnPodcast').onclick = () => setView(state.view === 'podcast' ? 'monitor' : 'podcast');
$('btnPost').onclick = () => setView(state.view === 'post' ? 'monitor' : 'post');
$('btnFeed').onclick = () => setView(state.view === 'feed' ? 'monitor' : 'feed');
$('btnRot').onclick = () => setView(state.view === 'rotation' ? 'monitor' : 'rotation');
$('btnStock').onclick = () => setView(state.view === 'stock' ? 'monitor' : 'stock');
function openStockPage(code) { closeDrawer(); StockPage.code = code; setView('stock'); }
$('marketTabs').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  state.market = b.dataset.m; state.period = 'day'; state.exchange = 'all'; state.sector = 'all'; state.sort = null; state.mode = 'live'; state.expanded.clear();
  if (state.market === 'US' && !['board', 'table', 'heatmap', 'screener'].includes(state.display)) state.display = 'board';
  if (state.market !== 'US' && ['heatmap', 'screener'].includes(state.display)) state.display = 'board';
  [...$('marketTabs').children].forEach(x => x.classList.toggle('on', x === b));
  tickClock(); setView('monitor'); loadMarket(true);
};

/* ---------- 市場監控 ---------- */
let refreshTimer = null;
async function loadMarket(showLoading) {
  clearTimeout(refreshTimer);
  const m = state.market;
  if (showLoading) $('viewMonitor').innerHTML = '<div class="card">載入中…</div>';
  try {
    const q = `m=${m}&period=${state.period}&exchange=${state.exchange}&mode=${state.mode}`;
    const [d, imp] = await Promise.all([api(`/api/market?${q}`), api(`/api/index-impact?m=${m}`)]);
    if (m !== state.market) return;
    state.data = d; state.impact = imp;
    renderMonitor();
  } catch (e) { $('viewMonitor').innerHTML = `<div class="card">資料載入失敗：${esc(e.message)}</div>`; }
  refreshTimer = setTimeout(() => loadMarket(false), STATIC ? 300000 : MARKETS[m].refresh);
}

function renderImpact() {
  const imp = state.impact;
  if (!imp) return '';
  const cards = imp.indices.map(x => {
    const iq = x.indexQuote;
    const st = x.status || {};
    const list = (rows, title, sum) => `<div><div class="row spread"><h3>${title}</h3><span class="tiny muted">前 20 檔 · 全部合計 <span class="${cls(sum)}">${sgn(sum, 3, '')}</span> 百分點</span></div>
      <table><thead><tr><th class="l">#</th><th class="l">名稱</th><th>推估權重</th><th>當日漲跌</th><th>貢獻（百分點）</th></tr></thead><tbody>
      ${(rows || []).map((r, i) => `<tr class="click" data-code="${esc(r.code)}"><td class="l muted">${i + 1}</td><td class="l namecell"><b>${esc(r.name)}</b><span>${esc(r.code)}</span></td><td class="num">${fmt(r.weight, 2)}%</td><td class="num ${cls(r.change)}">${sgn(r.change)}</td><td class="num ${cls(r.contribution)}">${sgn(r.contribution, 3, '')}</td></tr>`).join('') || `<tr><td colspan="5" class="l muted">${DASH}</td></tr>`}
      </tbody></table></div>`;
    return `<div class="idx">
      <div class="row spread"><h3>${esc(x.name)}</h3><span class="badge">${esc(x.method)}</span></div>
      <div class="tiny muted">指數報價（來源實際值）</div>
      <div class="quote num">${iq ? fmt(iq.close, 2) : DASH} <span class="${cls(iq?.change)}" style="font-size:1rem">${iq ? sgn(iq.change) : ''}</span></div>
      <div class="tiny muted">${iq ? `${esc(iq.source)} · 來源時間 ${tFmt(iq.marketTime)} · 約延遲 ${iq.delayMinutes} 分鐘` : esc(x.indexQuoteNote || '指數報價暫無')}${x.officialClose ? ` · 最近官方收盤 ${esc(x.officialClose.date)} ${fmt(x.officialClose.close)}` : ''}</div>
      <div class="kv">
        <div>推估漲幅（估算值）<b class="${cls(x.estimate)}">${st.ok ? sgn(x.estimate) : DASH}</b></div>
        <div>上漲 / 下跌<b>${st.ok ? `<span class="up">${x.up}</span> / <span class="down">${x.down}</span>` : DASH}</b><span class="tiny muted">${st.ok ? `平盤 ${x.flat} · 缺價 ${x.missing}` : ''}</span></div>
        <div>市值覆蓋率<b>${st.ok ? fmt(x.coverage, 2) + '%' : DASH}</b><span class="tiny muted">成分 ${x.universe || DASH} 檔</span></div>
      </div>
      <div class="meta"><span>權重基準日 <b>${esc(x.baseDate || DASH)}</b></span>${x.sharesDate ? `<span>股數日 <b>${esc(x.sharesDate)}</b></span>` : ''}${x.basketSource ? `<span>${esc(x.basketSource)} <b>${esc(x.basketDate || DASH)}</b></span>` : ''}<span>報價日 <b>${esc(x.quoteDate || DASH)}</b></span></div>
      ${st.ok ? '' : `<div class="explain"><span class="badge warn">暫停估算</span> ${esc(st.reason)}</div>`}
      ${st.ok && x.missing ? `<div class="tiny muted" style="margin-top:6px">缺報價 ${x.missing} 檔保留原權重，不視為平盤；淨貢獻未完整。${x.missingBase ? `另 ${x.missingBase} 檔缺股數或價格基準。` : ''}</div>` : ''}
      ${st.ok && x.top5Share != null ? `<div class="tiny muted">前 5 檔占拉抬貢獻 ${fmt(x.top5Share * 100, 0)}%</div>` : ''}
      ${st.ok ? `<div class="lists" style="margin-top:8px">${list(x.pullers, '拉抬排名', x.pullSum)}${list(x.draggers, '拖累排名', x.dragSum)}</div>` : ''}
    </div>`;
  }).join('');
  return `<div class="card"><div class="row spread"><div><h2>指數在被誰拉？</h2><div class="tiny muted">權值股拉抬與拖累 · 當日貢獻</div></div><button id="btnExplain">${state.explain ? '收合' : '計算說明'}</button></div>
    ${state.explain ? `<div class="explain">貢獻＝推估權重 × 個股當日漲跌幅，單位為「百分點」。${state.market === 'TW' ? '台股以普通股股數 × 前一交易日官方收盤推估市值權重。' : state.market === 'JP' ? '日股以野村 NEXT FUNDS 1321（日經 225）、1306（TOPIX）ETF 每日組成股數 × 前一日收盤近似權重。' : '美股以 SPDR SPY 每日持倉權重近似 S&P 500；NASDAQ 100 以 Invesco QQQ 持倉近似（來源拒絕雲端下載時，由管理者匯入 CSV）。'}「指數報價」為來源實際值，「推估漲幅」為估算值，兩者不同。固定看當日，不受下方族群週期與篩選影響。缺報價的成分股保留基準權重；基準過期或日期無法對齊時暫停估算。</div>` : ''}
    <div class="idx-grid" style="margin-top:10px">${cards}</div></div>`;
}

function controls() {
  const m = MARKETS[state.market], d = state.data;
  const sectors = d.sectors || [];
  const disp = [['board', '族群看板'], ['table', '排行表格'], ...(state.market === 'US' ? [['heatmap', 'TradingView 熱圖'], ['screener', '股票篩選器']] : [])];
  return `<div class="row spread">
    <div class="row">
      ${state.market !== 'US' ? `<div class="tabs" data-k="mode"><button data-v="live" class="${state.mode === 'live' ? 'on' : ''}">盤中監控</button><button data-v="after" class="${state.mode === 'after' ? 'on' : ''}">盤後排行</button></div>` : ''}
      <div class="tabs" data-k="period">${m.periods.map(([v, l]) => `<button data-v="${v}" class="${state.period === v ? 'on' : ''}">${l}</button>`).join('')}</div>
    </div>
    <div class="tabs" data-k="display">${disp.map(([v, l]) => `<button data-v="${v}" class="${state.display === v ? 'on' : ''}">${l}</button>`).join('')}</div>
  </div>
  <div class="row" style="margin-top:8px">
    ${m.exchanges ? `<label class="small">市場 <select data-k="exchange">${m.exchanges.map(([v, l]) => `<option value="${v}" ${state.exchange === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
    <label class="small">板塊 <select data-k="sector"><option value="all">全部板塊 (${d.total})</option>${sectors.map(s => `<option value="${esc(s.name)}" ${state.sector === s.name ? 'selected' : ''}>${esc(s.name)} (${s.count})</option>`).join('')}</select></label>
    <label class="small">顯示筆數 <select data-k="limit">${[[80, '前 80 檔'], [40, '前 40 檔'], [20, '前 20 檔'], [0, '全部']].map(([v, l]) => `<option value="${v}" ${state.limit === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <button id="btnReset">回原始排序</button>
  </div>`;
}

function statsBlock() {
  const d = state.data;
  return `<div class="stats">
    <div class="stat"><div class="k">全市場平均漲幅 · ${esc(MARKETS[state.market].periods.find(p => p[0] === state.period)?.[1])}</div><div class="v num ${cls(d.marketAverage)}">${sgn(d.marketAverage, 1)}</div><div class="tiny muted">依已取得報價的 ${d.priced} 檔計算</div></div>
    <div class="stat"><div class="k">上漲 / 下跌</div><div class="v num"><span class="up">${d.up}</span> / <span class="down">${d.down}</span></div><div class="tiny muted">平盤 ${d.flat} · 有價 ${d.priced}/${d.total}</div></div>
    <div class="stat"><div class="k">候選股</div><div class="v num">${d.candidates}</div><div class="tiny muted">當日漲幅 ≥ 3% 且預估量比 ≥ 1.5</div></div>
    <div class="stat"><div class="k">啟動族群</div><div class="v num">${d.activeSectors}</div><div class="tiny muted">至少 5 檔候選股</div></div>
  </div>`;
}

function memberRow(r) {
  return `<div class="member" data-code="${esc(r.code)}"><span><b>${esc(r.name)}</b> <span class="tiny muted">${esc(r.code)}</span> ${r.candidate ? '<span class="tag">候選</span>' : ''}</span><span class="num ${cls(r.change)}">${sgn(r.change, 1)}</span><span class="vr num">量 ${r.volumeRatio != null ? fmt(r.volumeRatio, 1) + ' 倍' : DASH}</span></div>`;
}

// 族群相對強弱的比較基準：當日用主要指數實際漲跌，其他期間用全市場平均
function benchmark() {
  const iq = state.impact?.indices?.[0]?.indexQuote;
  if (state.period === 'day' && iq?.change != null) return { value: iq.change, label: state.impact.indices[0].name };
  return { value: state.data.marketAverage, label: '全市場平均' };
}

function boardView() {
  const sectors = state.data.sectors.filter(s => state.sector === 'all' || s.name === state.sector);
  const bm = benchmark();
  return `<div class="boards">${sectors.map((s, i) => {
    const open = state.expanded.has(s.name);
    const shown = open ? s.members : s.members.slice(0, 10);
    return `<div class="board ${s.active ? 'active' : ''}"><header><h4>${String(i + 1).padStart(2, '0')} ${esc(s.name)}</h4><span class="num ${cls(s.average)}">平均 ${sgn(s.average, 1)}</span></header>
      <div class="bm"><span title="族群平均減去${esc(bm.label)}">相對${esc(bm.label)} <b class="num ${cls(s.average != null && bm.value != null ? s.average - bm.value : null)}">${s.average != null && bm.value != null ? sgn(s.average - bm.value, 1, ' 個百分點') : DASH}</b></span></div>
      <div class="bm"><span>候選 ${s.candidates}/${s.count}</span><span>需 5</span><span>估量 ${s.volumeRatio != null ? fmt(s.volumeRatio, 1) + ' 倍' : DASH}</span>${s.active ? '<span class="badge err">啟動</span>' : ''}<span>有資料 ${s.dataCount}</span></div>
      ${shown.map(memberRow).join('')}
      ${s.members.length > 10 ? `<button class="more" data-expand="${esc(s.name)}">${open ? '收合' : `還有 ${s.members.length - 10} 檔 · 展開`}</button>` : ''}</div>`;
  }).join('')}</div>`;
}

function tableView() {
  const d = state.data;
  let rows = state.rank === 'candidates' ? d.rankings.candidates : state.rank === 'volumeRatio' ? d.rankings.volumeRatio : d.rankings.change;
  if (state.sector !== 'all') rows = rows.filter(r => r.sector === state.sector);
  if (state.sort) { const { key, dir } = state.sort; rows = rows.slice().sort((a, b) => ((a[key] ?? -Infinity) > (b[key] ?? -Infinity) ? 1 : -1) * dir); }
  const total = rows.length;
  if (state.limit) rows = rows.slice(0, state.limit);
  const th = (k, l, left) => `<th class="sortable ${left ? 'l' : ''}" data-sort="${k}">${l}${state.sort?.key === k ? (state.sort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
  return `<div class="row spread"><div class="tabs" data-k="rank"><button data-v="candidates" class="${state.rank === 'candidates' ? 'on' : ''}">候選股</button><button data-v="volumeRatio" class="${state.rank === 'volumeRatio' ? 'on' : ''}">量比排行</button><button data-v="change" class="${state.rank === 'change' ? 'on' : ''}">漲幅排行</button></div><span class="tiny muted">顯示 ${rows.length} / ${total} 檔</span></div>
  <div class="scroll" style="margin-top:8px"><table><thead><tr><th class="l">#</th>${th('name', '名稱', 1)}${th('sector', '板塊', 1)}${th('price', '價格')}${th('change', state.market === 'US' && state.period !== 'day' ? `${state.period} 分滾動報酬` : '漲幅')}${th('dayChange', '當日')}${th('volumeRatio', '預估量比')}<th>狀態</th></tr></thead>
  <tbody>${rows.map((r, i) => `<tr class="click" data-code="${esc(r.code)}"><td class="l muted">${i + 1}</td><td class="l namecell"><b>${esc(r.name)}</b><span>${esc(r.code)}</span></td><td class="l small">${esc(r.sector)}</td><td class="num">${fmt(r.price, 2)}</td><td class="num ${cls(r.change)}">${sgn(r.change)}</td><td class="num ${cls(r.dayChange)}">${sgn(r.dayChange)}</td><td class="num">${r.volumeRatio != null ? fmt(r.volumeRatio, 2) + ' 倍' : DASH}</td><td>${r.candidate ? '<span class="badge err">候選</span>' : ''}</td></tr>`).join('') || `<tr><td colspan="8" class="l muted">目前沒有符合條件的個股</td></tr>`}</tbody></table></div>`;
}

function tvEmbed(kind) {
  const id = 'tv-' + kind;
  setTimeout(() => {
    const box = $(id); if (!box || box.dataset.loaded) return;
    box.dataset.loaded = 1;
    const s = document.createElement('script');
    s.src = `https://s3.tradingview.com/external-embedding/embed-widget-${kind === 'heatmap' ? 'stock-heatmap' : 'screener'}.js`;
    s.async = true;
    s.textContent = JSON.stringify(kind === 'heatmap'
      ? { dataSource: 'SPX500', blockSize: 'market_cap_basic', blockColor: 'change', grouping: 'sector', locale: 'zh_TW', colorTheme: 'light', hasTopBar: true, isZoomEnabled: true, width: '100%', height: '100%' }
      : { width: '100%', height: '100%', defaultColumn: 'overview', defaultScreen: 'most_capitalized', market: 'america', showToolbar: true, colorTheme: 'light', locale: 'zh_TW' });
    box.appendChild(s);
  });
  return `<div class="tv-frame" id="${id}"><div class="tradingview-widget-container__widget"></div></div><div class="tiny muted" style="margin-top:6px">TradingView 官方嵌入小工具，資料與延遲依 TradingView 定義。</div>`;
}

function renderMonitor() {
  const d = state.data, m = MARKETS[state.market];
  if (!d.ready) { $('viewMonitor').innerHTML = renderImpact() + `<div class="card">${esc(d.reason)}，資料建立中。</div>`; return bindMonitor(); }
  const body = state.display === 'board' ? boardView() : state.display === 'table' ? tableView() : tvEmbed(state.display);
  $('viewMonitor').innerHTML = renderImpact() + `<div class="card">
    <div class="row spread"><div><h2>${m.name} · ${state.mode === 'after' ? '盤後排行' : '盤中族群監控'}</h2><div class="tiny muted">${esc(d.scope)}</div></div>
    <div class="meta">
      <span>來源行情時間 <b>${tFmt(d.sourceTime)}</b></span>
      <span>資料延遲 <b>${d.delayMinutes != null ? `約 ${d.delayMinutes} 分鐘` : DASH}</b></span>
      <span>最後成功更新 <b>${d.lastSuccess ? ago(d.lastSuccess) : DASH}</b></span>
      <span>刷新頻率 <b>${d.staticSite ? '排程約每 10–15 分鐘' : `每 ${d.refreshSeconds} 秒`}</b></span>
      <span>${d.marketOpen ? '<span class="badge ok">交易中</span>' : '<span class="badge">已收盤 · 保留最後資料</span>'}</span>
      ${d.lastError ? `<span class="badge warn" title="${esc(d.lastError)}">上次更新失敗 ${ago(d.lastErrorAt)}</span>` : ''}
    </div></div>
    ${d.periodBasis ? `<div class="tiny muted" style="margin-top:4px">${esc(d.periodBasis)}</div>` : ''}
    ${statsBlock()}${controls()}<div style="margin-top:12px">${body}</div>
    <div class="tiny muted" style="margin-top:10px">${state.market === 'TW' ? `名單 ${esc(d.universeDate)} · 上市 ${d.counts?.tse} 檔、上櫃 ${d.counts?.otc} 檔 · 歷史至 ${esc(d.historyDate)}（${d.historyDays} 個交易日）· ${esc(d.priceBasis)}` : state.market === 'JP' ? `名單 ${esc(d.universeDate)} · Prime ${d.counts?.prime}、Standard ${d.counts?.standard}、Growth ${d.counts?.growth} · ${esc(d.priceBasis)}` : `觀察名單 ${d.total} 檔`} · 缺報價 ${d.missingCodes?.length || 0} 檔 · 預估量比＝目前成交量÷盤中經過比例÷20 日均量（線性換算）· 紅色上漲、綠色下跌</div>
  </div>`;
  bindMonitor();
}

function bindMonitor() {
  const v = $('viewMonitor');
  v.querySelectorAll('.tabs[data-k]').forEach(t => t.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    const k = t.dataset.k;
    state[k] = b.dataset.v;
    if (k === 'display' || k === 'rank') return renderMonitor();
    loadMarket(false);
  });
  v.querySelectorAll('select[data-k]').forEach(s => s.onchange = () => { const k = s.dataset.k; state[k] = k === 'limit' ? Number(s.value) : s.value; if (k === 'exchange') loadMarket(false); else renderMonitor(); });
  const reset = $('btnReset'); if (reset) reset.onclick = () => { state.sort = null; state.sector = 'all'; state.limit = 80; state.rank = 'change'; state.expanded.clear(); renderMonitor(); };
  const ex = $('btnExplain'); if (ex) ex.onclick = () => { state.explain = !state.explain; renderMonitor(); };
  v.querySelectorAll('[data-expand]').forEach(b => b.onclick = () => { const n = b.dataset.expand; state.expanded.has(n) ? state.expanded.delete(n) : state.expanded.add(n); renderMonitor(); });
  v.querySelectorAll('th[data-sort]').forEach(th => th.onclick = () => { const k = th.dataset.sort; state.sort = state.sort?.key === k ? { key: k, dir: -state.sort.dir } : { key: k, dir: -1 }; renderMonitor(); });
  v.querySelectorAll('[data-code]').forEach(el => el.onclick = () => openStock(state.market, el.dataset.code));
}

/* ---------- 個股調查 ---------- */
function sparkline(points, prevClose, vwap) {
  if (!points?.length) return `<div class="muted small">分時資料暫無</div>`;
  const W = 520, H = 160, P = 4;
  const ys = points.map(p => p[1]).concat(prevClose ? [prevClose] : []).concat(vwap ? [vwap] : []);
  const min = Math.min(...ys), max = Math.max(...ys);
  const x = i => P + (i / Math.max(1, points.length - 1)) * (W - 2 * P);
  const y = v => H - P - ((v - min) / (max - min || 1)) * (H - 2 * P);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join('');
  const last = points.at(-1)[1];
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" style="height:160px">${prevClose ? `<line x1="0" x2="${W}" y1="${y(prevClose)}" y2="${y(prevClose)}" stroke="#9aa7b5" stroke-dasharray="4 4"/>` : ''}${vwap ? `<line x1="0" x2="${W}" y1="${y(vwap)}" y2="${y(vwap)}" stroke="#d97706" stroke-dasharray="2 3"/>` : ''}<path d="${line}" fill="none" stroke="${last >= (prevClose || last) ? '#b82840' : '#247757'}" stroke-width="1.6"/></svg>
  <div class="legend"><span><i style="background:#9aa7b5"></i>昨收</span>${vwap ? '<span><i style="background:#d97706"></i>VWAP（估算）</span>' : ''}</div>`;
}

async function openStock(market, code) {
  const dr = $('drawer');
  $('overlay').classList.add('open'); dr.classList.add('open'); dr.setAttribute('aria-hidden', 'false');
  dr.innerHTML = `<button class="close" onclick="closeDrawer()">關閉</button><h2>${esc(code)}</h2><p class="muted">查詢調查資訊中…</p>`;
  try {
    const s = await api(`/api/stock-insight?market=${market}&code=${encodeURIComponent(code)}`);
    const t = s.technical || {}, v = s.volume || {}, q = s.quote || {};
    const vol = w => w ? `${fmt(w.shares, 0)} 股<br><span class="tiny muted">量比 ${w.ratio != null ? fmt(w.ratio, 2) + ' 倍' : DASH}（${esc(w.basis)}）</span>` : DASH;
    const tvSym = market === 'TW' ? `TWSE:${code}` : market === 'JP' ? `TSE:${code}` : code;
    dr.innerHTML = `<button class="close" onclick="closeDrawer()">關閉</button>
      <h2>${esc(s.name)} <span class="muted small">${esc(code)} · ${esc(s.symbol)}</span>${market === 'TW' ? ` <button class="fwatch ${Watch.has(code) ? 'on' : ''}" id="drWatch">${Watch.has(code) ? '★ 已追蹤' : '☆ 加入追蹤'}</button> <button class="fwatch" id="drFull">📊 完整財報</button>` : ''}</h2>
      <div class="quote num" style="font-size:1.5rem;font-weight:700">${fmt(q.price)} <span class="${cls(q.dayChange)}" style="font-size:1rem">${sgn(q.dayChange)}</span></div>
      <div class="tiny muted">來源行情時間 ${tFmt(q.marketTime, MARKETS[market].zone)} · ${esc(s.sources?.intraday?.source || '')} ${esc(s.sources?.intraday?.granularity || '')} · 查詢 ${ago(s.fetchedAt)}</div>
      ${s.staticSite ? `<section><h4>分時圖</h4><div id="tvMini" style="height:220px"></div><div class="tiny muted">TradingView 官方小工具；VWAP 與 5／15 分鐘量能需要即時後端，免費版顯示「—」</div></section>
      <section><h4>量能</h4><div class="grid2"><div>預估量比（全日）<b>${s.volumeRatio != null ? fmt(s.volumeRatio, 2) + ' 倍' : DASH}</b></div><div>近 5／15 分鐘<b>${DASH}</b></div></div></section>` : `<section><h4>分時圖</h4>${sparkline(s.chart, q.previousClose, s.vwap)}<div class="tiny muted">VWAP ${fmt(s.vwap)} · ${esc(s.vwapBasis || '')}</div></section>
      <section><h4>量能</h4><div class="grid2"><div>近 5 分鐘<b>${vol(v.five)}</b></div><div>近 15 分鐘<b>${vol(v.fifteen)}</b></div></div></section>`}
      <section><h4>均線與突破位置</h4><div class="grid2">
        <div>MA5 / MA20<b>${fmt(t.sma5)} / ${fmt(t.sma20)}</b></div><div>MA60<b>${fmt(t.sma60)}</b></div>
        <div>20 日高點<b>${fmt(t.high20)}</b><span class="tiny ${cls(t.distance20)}">距離 ${sgn(t.distance20)}${t.breakout20 ? ' · 已突破' : ''}</span></div>
        <div>60 日高點<b>${fmt(t.high60)}</b><span class="tiny ${cls(t.distance60)}">距離 ${sgn(t.distance60)}${t.breakout60 ? ' · 已突破' : ''}</span></div></div></section>
      <section><h4>近期漲幅</h4><div class="grid2"><div>5 日<b class="${cls(t.return5)}">${sgn(t.return5)}</b></div><div>20 日<b class="${cls(t.return20)}">${sgn(t.return20)}</b></div><div>60 日<b class="${cls(t.return60)}">${sgn(t.return60)}</b></div>
        <div>同族群排名<b>${s.sectorRank?.rank ? `${s.sectorRank.rank} / ${s.sectorRank.of}` : DASH}</b><span class="tiny muted">${esc(s.sectorRank?.sector || '')}</span></div></div></section>
      <section><h4>相對市場表現</h4><div class="grid2"><div>個股當日<b class="${cls(s.relative?.dayChange)}">${sgn(s.relative?.dayChange)}</b></div><div>市場平均<b class="${cls(s.relative?.marketAverage)}">${sgn(s.relative?.marketAverage)}</b></div><div>相對強弱<b class="${cls(s.relative?.vsMarket)}">${sgn(s.relative?.vsMarket, 2, ' 個百分點')}</b></div></div></section>
      ${market === 'TW' ? '<div id="fundBox"><section><h4>估值、法人、月營收與集保</h4><div class="muted small">載入中…</div></section></div>' : ''}
      <section><h4>相關公告</h4>${s.announcements?.items?.length ? s.announcements.items.map(a => `<div class="small">${esc(a.date)}｜${esc(a.title)}</div>`).join('') + `<div class="tiny muted">${esc(s.announcements.source)}</div>` : `<div class="muted small">${DASH} ${esc(s.announcements?.note || s.announcements?.error || '近期無公告')}</div>`}</section>
      <section><h4>相關消息</h4>${s.news?.length ? s.news.map(n => `<div class="small"><a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.title)}</a> <span class="tiny muted">${esc(n.source)} · ${new Date(n.publishedAt).toLocaleString('zh-TW', { hour12: false })}</span></div>`).join('') : `<div class="muted small">${DASH}</div>`}<div class="tiny muted">${esc(s.newsMatch)}</div></section>
      <section><a href="https://www.tradingview.com/symbols/${esc(tvSym.replace(':', '-'))}/" target="_blank" rel="noopener">在 TradingView 開啟</a></section>`;
    const df = $('drFull'); if (df) df.onclick = () => openStockPage(code);
    const dw = $('drWatch'); if (dw) dw.onclick = () => { const on = Watch.toggle(code); dw.classList.toggle('on', on); dw.textContent = on ? '★ 已追蹤' : '☆ 加入追蹤'; if (state.view === 'feed') Feed.render(); };
    if (market === 'TW') api(`/api/fundamentals/stock?code=${encodeURIComponent(code)}`).then(f => { const b = $('fundBox'); if (b) b.innerHTML = fundSection(f); }).catch(() => { const b = $('fundBox'); if (b) b.innerHTML = `<section><h4>估值、法人、月營收與集保</h4><div class="muted small">${DASH}</div></section>`; });
    if (s.staticSite) { const box = $('tvMini'); const sc = document.createElement('script'); sc.src = 'https://s3.tradingview.com/external-embedding/embed-widget-mini-symbol-overview.js'; sc.async = true; sc.textContent = JSON.stringify({ symbol: tvSym, width: '100%', height: 220, locale: 'zh_TW', dateRange: '1D', colorTheme: 'light', isTransparent: true, autosize: true }); box.appendChild(sc); }
  } catch (e) { dr.innerHTML = `<button class="close" onclick="closeDrawer()">關閉</button><p>查詢失敗：${esc(e.message)}</p>`; }
}
// 估值：目前值、兩年位置條、族群比較、本益比走勢
function valSection(f) {
  const v = f.val, peer = f.peer;
  if (!v) return '<h4>估值</h4><div class="muted small">— 尚無本益比資料（ETF、新上市或資料未公布）</div>';
  const item = (label, m, unit, d, cheapIsHigh, peerMed) => {
    const cheap = m?.pct == null ? null : cheapIsHigh ? m.pct : 100 - m.pct; // 比過去兩年幾 % 的時間便宜
    const left = cheap == null ? null : 100 - cheap; // 條：左便宜、右昂貴
    return `<div class="vitem"><span class="small muted">${label}</span><b>${m?.v != null ? fmt(m.v, d) + unit : DASH}</b>
      <div class="pbar" title="左邊便宜、右邊昂貴">${left != null ? `<i style="left:${left.toFixed(1)}%"></i>` : ''}</div>
      <span class="tiny muted">${cheap != null ? `比過去兩年 <b class="ink">${Math.round(cheap)}%</b> 的時間便宜` : m?.v == null ? (label === '本益比' ? '虧損或無盈餘，不計算' : '無資料') : `累積中（需 20 週，現有 ${m.n} 週）`}</span>
      <span class="tiny muted">兩年區間 ${m?.min != null ? `${fmt(m.min, d)}–${fmt(m.max, d)}` : DASH}${peerMed != null ? `｜族群中位數 ${fmt(peerMed, d)}` : ''}</span></div>`;
  };
  const h = (v.history || []).filter(x => x[1] != null);
  let chart = '';
  if (h.length >= 4) {
    const W = 300, H = 64, ys = h.map(x => x[1]), lo = Math.min(...ys), hi = Math.max(...ys), sp = hi - lo || 1;
    const px = i => (i / (h.length - 1)) * W, py = y => H - 4 - ((y - lo) / sp) * (H - 8);
    const med = v.pe.med;
    chart = `<div class="vchart"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline fill="none" stroke="#6366f1" stroke-width="1.6" vector-effect="non-scaling-stroke" points="${h.map((x, i) => px(i).toFixed(1) + ',' + py(x[1]).toFixed(1)).join(' ')}"/>${med != null ? `<line x1="0" x2="${W}" y1="${py(med).toFixed(1)}" y2="${py(med).toFixed(1)}" stroke="#94a3b8" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>` : ''}</svg>
      <div class="tiny muted row spread"><span>${esc(h[0][0])}</span><span>本益比每週走勢（虛線為中位數 ${fmt(med, 1)} 倍）</span><span>${esc(h.at(-1)[0])}</span></div></div>`;
  }
  return `<h4>估值 <span class="tiny muted">資料日 ${esc(v.history?.at(-1)?.[0] || DASH)}${peer ? `｜同族群：${esc(peer.sector)} ${peer.count} 檔` : ''}</span></h4>
    <div class="vgrid">${item('本益比', v.pe, ' 倍', 2, false, peer?.peMedian)}${item('股價淨值比', v.pb, ' 倍', 2, false, peer?.pbMedian)}${item('殖利率', v.dy, '%', 2, true, peer?.dyMedian)}</div>${chart}`;
}
// 三大法人：今日、5 日、20 日、連續天數＋近 20 日長條
function instSection(f) {
  const n = f.inst;
  if (!n) return '<h4>三大法人</h4><div class="muted small">— 尚無資料</div>';
  const lot = x => x == null ? DASH : `<span class="${cls(x)}">${x > 0 ? '+' : ''}${x.toLocaleString('zh-TW')}</span>`;
  const st = s => !s ? DASH : `<span class="${cls(s)}">連 ${Math.abs(s)} ${s > 0 ? '買' : '賣'}</span>`;
  const h = n.history || [];
  const bars = i => { const mx = Math.max(1, ...h.map(x => Math.abs(x[i] || 0))); return `<div class="ibars">${h.map(x => { const val = x[i] || 0, ht = Math.abs(val) / mx * 26; return `<div title="${esc(x[0])}：${val > 0 ? '+' : ''}${val.toLocaleString('zh-TW')} 張"><span class="${val >= 0 ? 'pos' : 'neg'}" style="height:${Math.max(val ? 1 : 0, ht).toFixed(1)}px;${val >= 0 ? 'bottom:50%' : 'top:50%'}"></span></div>`; }).join('')}</div>`; };
  return `<h4>三大法人買賣超（張） <span class="tiny muted">資料日 ${esc(h.at(-1)?.[0] || DASH)}</span></h4>
    <table class="mini"><thead><tr><th class="l"></th><th>今日</th><th>近 5 日</th><th>近 20 日</th><th>連續</th></tr></thead><tbody>
    <tr><td class="l">外資</td><td class="num">${lot(n.f1)}</td><td class="num">${lot(n.f5)}</td><td class="num">${lot(n.f20)}</td><td class="num">${st(n.fS)}</td></tr>
    <tr><td class="l">投信</td><td class="num">${lot(n.t1)}</td><td class="num">${lot(n.t5)}</td><td class="num">${lot(n.t20)}</td><td class="num">${st(n.tS)}</td></tr>
    <tr><td class="l">自營商</td><td class="num">${lot(n.d1)}</td><td class="num">${lot(n.d5)}</td><td class="num">${DASH}</td><td class="num">${DASH}</td></tr></tbody></table>
    ${h.length > 1 ? `<div class="ibar-row"><span class="tiny muted">外資</span>${bars(1)}</div><div class="ibar-row"><span class="tiny muted">投信</span>${bars(2)}</div><div class="tiny muted">近 ${h.length} 個交易日，紅色買超、綠色賣超</div>` : ''}`;
}
// 財報：最新一季重點＋逐季趨勢表（從本站開始收錄的季別起累積）
function finBlock(fin) {
  if (!fin) return '';
  const sea = x => x.replace('Q', ' Q');
  const p1 = x => x != null ? fmt(x, 1) + '%' : DASH;
  const h = fin.history || [];
  return `<h4 style="margin-top:12px">財報 <span class="tiny muted">${esc(sea(fin.season))}（累計數）</span></h4>
    <div class="grid2"><div>累計 EPS<b>${fin.eps != null ? fmt(fin.eps, 2) + ' 元' : DASH}</b>${fin.quarterEps != null ? `<span class="tiny muted">單季 ${fmt(fin.quarterEps, 2)} 元</span>` : ''}</div>
    <div>毛利率／營益率／淨利率<b>${p1(fin.grossMargin)} / ${p1(fin.opMargin)} / ${p1(fin.netMargin)}</b></div>
    <div>ROE（年化）<b>${p1(fin.roe)}</b><span class="tiny muted">累計淨利換算全年 ÷ 母公司權益</span></div>
    <div>負債比<b>${p1(fin.debtRatio)}</b><span class="tiny muted">流動比 ${p1(fin.currentRatio)}｜每股淨值 ${fin.nav != null ? fmt(fin.nav, 2) + ' 元' : DASH}</span></div></div>
    ${h.length >= 2 ? `<div class="scroll"><table class="mini" style="margin-top:8px"><thead><tr><th class="l">季別</th><th>單季 EPS</th><th>單季毛利率</th><th>單季營益率</th><th>ROE 年化</th><th>負債比</th></tr></thead><tbody>${h.slice().reverse().map(x => `<tr><td class="l">${esc(sea(x.season))}</td><td class="num">${x.quarterEps != null ? fmt(x.quarterEps, 2) : DASH}</td><td class="num">${p1(x.qGrossMargin)}</td><td class="num">${p1(x.qOpMargin)}</td><td class="num">${p1(x.roe)}</td><td class="num">${p1(x.debtRatio)}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="tiny muted" style="margin-top:4px">逐季趨勢從 ${esc(sea(h[0]?.season || fin.season))} 開始累積，每季財報公布後自動多一列（下一季約在 3 月底前公布）。</div>`}
    <div class="tiny muted">來源：證交所／櫃買中心綜合損益表、資產負債表開放資料。金融業沒有毛利、營收口徑不同，不計算毛利率、營益率與淨利率。</div>`;
}
// 董監持股、質押與股利
function insiderSection(f) {
  const d = f.insider;
  if (!d) return '<h4>董監持股與股利</h4><div class="muted small">— 尚無資料</div>';
  const ym = m => m ? m.replace('-', '/') : DASH;
  const pctB = (x, dd = 2) => x != null ? fmt(x, dd) + '%' : DASH;
  const warn = d.pledgePct != null && d.pledgePct >= 30;
  const divs = d.dividends || [], ex = d.exdiv || [];
  const today = new Date().toISOString().slice(0, 10);
  const up = ex.filter(x => x.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  return `<h4>董監持股與股利 <span class="tiny muted">董監資料 ${esc(ym(d.month))}</span></h4>
    <div class="grid2"><div>董監持股比例<b>${pctB(d.dirPct)}</b>${d.dirChg != null ? `<span class="tiny muted">較 ${esc(ym(d.prevMonth))} ${sgn(d.dirChg, 2, ' 個百分點')}</span>` : '<span class="tiny muted">月變化從本站收錄後累積</span>'}</div>
    <div>董監質押比例<b class="${warn ? 'up' : ''}">${pctB(d.pledgePct)}</b>${warn ? '<span class="badge err">質押偏高</span>' : '<span class="tiny muted">設質股數 ÷ 董監持股</span>'}</div>
    ${d.majorPct ? `<div>持股 10% 以上大股東<b>${pctB(d.majorPct)}</b></div>` : ''}</div>
    ${up.length ? `<div class="small" style="margin-top:8px">📅 即將除${esc(up[0].kind || '息')}：<b>${esc(up[0].date)}</b>${up[0].cash ? `，現金 ${fmt(up[0].cash, 4).replace(/0+$/, '').replace(/\.$/, '')} 元` : ''}${up[0].stockRatio ? `，配股率 ${up[0].stockRatio}` : ''}</div>` : ''}
    ${divs.length ? `<table class="mini" style="margin-top:8px"><thead><tr><th class="l">股利所屬</th><th>現金（元）</th><th>股票（元）</th><th>董事會日期</th></tr></thead><tbody>${divs.map(x => `<tr><td class="l">${x.y} ${esc(x.p)}</td><td class="num">${fmt(x.cash, 2)}</td><td class="num">${x.stock ? fmt(x.stock, 2) : DASH}</td><td class="num">${esc(x.board || DASH)}</td></tr>`).join('')}</tbody></table>`
      : `<div class="tiny muted" style="margin-top:6px">股利明細目前只有上市公司的開放資料（近兩個股利年度）；上櫃公司請看估值區的殖利率與上方除權息預告。</div>`}
    ${ex.filter(x => x.date < today).length ? `<div class="tiny muted" style="margin-top:4px">近期除權息：${ex.filter(x => x.date < today).slice(0, 4).map(x => `${esc(x.date)} ${esc(x.kind)}${x.cash ? ' ' + fmt(x.cash, 2) + ' 元' : ''}`).join('｜')}</div>` : ''}
    <div class="tiny muted">來源：證交所／櫃買中心董監事持股餘額明細（每月）、上市公司股利分派情形、除權息預告表。董監持股含法人代表人，同一法人占多席只算一次。</div>`;
}
function fundSection(f) {
  return `<section>${valSection(f)}</section><section>${instSection(f)}</section><section>${fundSectionRest(f)}</section><section>${insiderSection(f)}</section>`;
}
function fundSectionRest(f) {
  const r = f.revenue, t = f.tdcc;
  const ym = m => m ? m.replace('-', '/') : DASH;
  const bars = r?.history?.length ? (() => { const h = r.history; const mx = Math.max(...h.map(x => x[1] || 0)) || 1; return `<div class="revbars">${h.map(([m, v, y]) => `<div title="${ym(m)}：${v != null ? fmt(v / 1e5, 2) + ' 億元' : DASH}，年增 ${sgn(y, 1)}"><span style="height:${Math.max(2, (v || 0) / mx * 60)}px" class="${y > 0 ? 'pos' : 'neg'}"></span><i>${m.slice(5)}</i></div>`).join('')}</div>`; })() : '';
  const streak = n => n >= 35 ? '35 個月以上' : `${n} 個月`;
  return `<h4>月營收、財報與集保籌碼</h4>
    <div class="grid2"><div>月營收（${ym(r?.month)}）<b>${r?.rev != null ? fmt(r.rev / 1e5, 2) + ' 億元' : DASH}</b></div><div>年增率<b class="${cls(r?.yoy)}">${sgn(r?.yoy, 1)}</b></div>
    <div>月增率<b class="${cls(r?.mom)}">${sgn(r?.mom, 1)}</b></div><div>累計年增<b class="${cls(r?.cumYoy)}">${sgn(r?.cumYoy, 1)}</b></div>
    <div>連續年增<b>${r ? streak(r.yoyStreak) : DASH}</b></div><div>營收創新高<b>${r?.newHigh ? `<span class="badge err">${r.highOf} 個月新高</span>${r.highStreak > 1 ? ` 連續 ${r.highStreak} 個月` : ''}` : r ? '否' : DASH}</b></div></div>
    ${bars}${r?.note ? `<div class="tiny muted">公司說明：${esc(r.note)}</div>` : ''}
    <div class="grid2" style="margin-top:8px"><div>千張大戶比例<b>${t?.bigPct != null ? fmt(t.bigPct, 2) + '%' : DASH}</b><span class="tiny muted">週變化 ${t?.bigChg1 != null ? sgn(t.bigChg1, 2, ' 個百分點') : DASH}｜4 週 ${t?.bigChg4 != null ? sgn(t.bigChg4, 2, ' 個百分點') : DASH}</span></div>
    <div>股東人數<b>${t?.holders != null ? fmt(t.holders, 0) + ' 人' : DASH}</b><span class="tiny muted">週變化 ${sgn(t?.holdersChg1, 2)}｜4 週 ${sgn(t?.holdersChg4, 2)}</span></div></div>
    ${finBlock(f.fin)}
    <div class="tiny muted">集保資料日 ${esc(t?.history?.at(-1)?.[0] || DASH)}。大戶比例上升、股東人數減少通常代表籌碼集中。月營收來源：證交所／櫃買中心、公開資訊觀測站。</div>`;
}
function closeDrawer() { $('overlay').classList.remove('open'); $('drawer').classList.remove('open'); $('drawer').setAttribute('aria-hidden', 'true'); }
$('overlay').onclick = closeDrawer;
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
window.closeDrawer = closeDrawer;
window.openStock = openStock;

/* ---------- Podcast 資料庫 ---------- */
const LABELS = { '主持人觀點': 'label-host', '主持人自述': 'label-host', '編者分析': 'label-editor', '已查證事實': 'label-fact', '事實查核': 'label-fact' };
const labelClass = l => Object.entries(LABELS).find(([k]) => String(l || '').includes(k))?.[1] || '';
const Podcast = {
  data: null, show: 'all', ep: null, q: '', scope: 'all', results: null,
  async open() { if (!this.data) await this.load(); this.render(); },
  async load() { try { this.data = await api('/api/podcasts'); } catch (e) { this.data = { shows: [], episodes: [], error: e.message }; } },
  color(id) { return this.data.shows.find(s => s.id === id)?.color || '#999'; },
  render() {
    const d = this.data;
    const eps = d.episodes.filter(e => this.show === 'all' || e.showId === this.show);
    $('viewPodcast').innerHTML = `<div class="pod-layout">
      <aside class="card pod-side"><h2>節目資料庫</h2>
        <div class="show-chip ${this.show === 'all' ? 'on' : ''}" data-show="all"><span class="dot" style="background:#203044"></span>全部節目 <span class="muted small">${d.total || 0}</span></div>
        ${d.shows.map(s => `<div class="show-chip ${this.show === s.id ? 'on' : ''}" data-show="${s.id}"><span class="dot" style="background:${s.color}"></span>${esc(s.name)} <span class="muted small">${s.episodeCount} 集 · ${esc(s.host)}</span></div>`).join('')}
        <div style="margin-top:10px">${eps.map(e => `<div class="ep-item ${this.ep?.id === e.id ? 'on' : ''}" style="--c:${this.color(e.showId)}" data-ep="${esc(e.id)}"><div class="lab">${esc(e.showName)} · ${esc(e.episodeLabel)} · ${esc(e.date)}</div>${esc(e.title)}</div>`).join('') || '<p class="muted small">尚未匯入單集。請將整理稿放入 podcasts/episodes/。</p>'}</div>
      </aside>
      <div>
        <div class="card"><form id="podSearch" class="row"><input type="search" id="podQ" placeholder="搜尋全文或整理內容，例如 台積電、NVDA、資安" value="${esc(this.q)}" style="flex:1;min-width:200px">
          <select id="podScope"><option value="all" ${this.scope === 'all' ? 'selected' : ''}>全文＋整理</option><option value="notes" ${this.scope === 'notes' ? 'selected' : ''}>只搜整理內容</option><option value="transcript" ${this.scope === 'transcript' ? 'selected' : ''}>只搜逐字稿</option></select>
          <button type="submit">搜尋</button></form><div class="tiny muted" style="margin-top:6px">支援常見公司別名與中英文（例：輝達＝NVIDIA＝NVDA）。搜尋在伺服器以程式比對，不呼叫 AI。節目分類：${this.show === 'all' ? '全部' : esc(d.shows.find(s => s.id === this.show)?.name)}</div>
          <div id="podResults">${this.renderResults()}</div></div>
        <div id="podEpisode">${this.ep ? this.renderEpisode(this.ep) : '<div class="card muted">從左側選擇單集，或搜尋關鍵字。</div>'}</div>
      </div></div>`;
    const v = $('viewPodcast');
    v.querySelectorAll('[data-show]').forEach(el => el.onclick = () => { this.show = el.dataset.show; if (this.q) this.search(); else this.render(); });
    v.querySelectorAll('[data-ep]').forEach(el => el.onclick = () => this.openEpisode(el.dataset.ep));
    $('podSearch').onsubmit = e => { e.preventDefault(); this.q = $('podQ').value.trim(); this.scope = $('podScope').value; this.search(); };
    v.querySelectorAll('[data-hit]').forEach(el => el.onclick = () => this.openEpisode(el.dataset.hit, el.dataset.time, el.dataset.sec));
  },
  renderResults() {
    const r = this.results;
    if (!r) return '';
    if (!r.total) return `<p class="muted small">找不到「${esc(r.query)}」。</p>`;
    return `<p class="small muted">共 ${r.total} 筆命中${r.total > r.results.length ? `，顯示前 ${r.results.length} 筆` : ''}</p>` + r.results.map(x => `<div class="result" data-hit="${esc(x.episodeId)}" data-time="${esc(x.time || '')}" data-sec="${esc(x.sectionId || '')}">
      <div class="small"><span class="badge" style="border-color:${this.color(x.showId)};color:${this.color(x.showId)}">${esc(x.showName)}</span> <b>${esc(x.episodeLabel)}</b> ${esc(x.title)} <span class="tiny muted">${esc(x.date)} · ${esc(x.kind)}${x.time ? ` · ⏱ ${esc(x.time)}` : ''}</span></div>
      <div class="small">${typeof x.snippet === 'string' ? esc(x.snippet) : `${esc(x.snippet.before)}<span class="hit">${esc(x.snippet.hit)}</span>${esc(x.snippet.after)}`}</div></div>`).join('');
  },
  async search() {
    if (!this.q) { this.results = null; return this.render(); }
    this.results = await api(`/api/podcasts/search?q=${encodeURIComponent(this.q)}&show=${this.show}&scope=${this.scope}`);
    this.render();
  },
  async openEpisode(id, time, sec) {
    this.ep = await api(`/api/podcasts/episode/${encodeURIComponent(id)}`);
    this.render();
    const target = (time && document.querySelector(`[data-tc="${CSS.escape(time)}"]`)) || (sec && document.getElementById('sec-' + sec)) || $('podEpisode');
    const fold = target.closest && target.closest('details'); if (fold) fold.open = true;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (time && target.dataset?.tc) { target.style.background = '#fff7d6'; setTimeout(() => target.style.background = '', 2500); }
  },
  renderEpisode(e) {
    const img = e.summaryImage;
    return `<div class="card"><div class="tiny muted">${esc(e.showName)} · ${esc(e.host)} · ${esc(e.episodeLabel)} · ${esc(e.date)} · ${esc(e.duration || '')}</div>
      <h2>${esc(e.title)}</h2>
      ${img ? `<img class="summary-img" src="${esc(imgUrl(img.src))}" alt="${esc(img.alt)}" width="${img.width || ''}" height="${img.height || ''}" loading="lazy" onerror="this.outerHTML='<div class=explain>摘要圖檔尚未匯入：'+this.alt+'</div>'">` : '<div class="explain">此集尚無摘要圖。</div>'}
      ${e.description ? `<p class="small">${esc(e.description)}</p>` : ''}
      ${(e.sections || []).map(s => `<div class="sec" id="sec-${esc(s.id)}"><h3>${esc(s.title)} ${s.label ? `<span class="badge ${labelClass(s.label)}">${esc(s.label)}</span>` : ''}</h3>
        ${(s.items || []).map(it => `<div class="it" ${it.time ? `data-tc="${esc(it.time)}"` : ''}>${it.time ? `<span class="tc">${esc(it.time)}</span>` : ''}${it.label ? `<span class="badge ${labelClass(it.label)}">${esc(it.label)}</span> ` : ''}<b>${esc(it.title || '')}</b><div class="small">${esc(it.text || '')}</div>${it.source ? `<div class="tiny muted">來源：${it.url ? `<a href="${esc(it.url)}" target="_blank" rel="noopener">${esc(it.source)}</a>` : esc(it.source)}${it.date ? ` · ${esc(it.date)}` : ''}</div>` : ''}${(it.links || []).length ? `<div class="tiny muted">來源：${it.links.map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(n)}</a>`).join('、')}</div>` : ''}${it.limits ? `<div class="tiny muted">查核限制：${esc(it.limits)}</div>` : ''}</div>`).join('')}</div>`).join('')}
      ${(e.transcript || []).length ? `<details class="sec transcript" id="sec-transcript"><summary><h3 style="display:inline">完整逐字稿 <span class="badge">機器轉錄・未完整人工校對</span></h3> <span class="tiny muted">${e.transcript.length} 段，點開展開</span></summary>
        ${e.transcript.map(t => { const tc = t.time || t.start || ''; return `<div class="it small" ${tc ? `data-tc="${esc(tc)}"` : ''}>${tc ? `<span class="tc">${esc(tc)}</span>` : ''}${esc(t.text || '')}</div>`; }).join('')}</details>` : ''}
      ${e.coverage ? `<div class="explain">辨識與查核說明：${esc(e.coverage)}</div>` : ''}
      ${e.sourceUrl ? `<p class="tiny"><a href="${esc(e.sourceUrl)}" target="_blank" rel="noopener">收聽原節目</a></p>` : ''}</div>`;
  },
};

/* ---------- 盤後資料 ---------- */
function lineChart({ series, height = 300, yFmt = v => fmt(v, 1), xKey = 'date' }) {
  const all = series.flatMap(s => s.points);
  if (!all.length) return '<div class="muted small">尚無資料</div>';
  const W = 900, H = height, L = 52, R = 12, T = 10, B = 26;
  const dates = [...new Set(all.map(p => p[xKey]))].sort();
  const vals = all.map(p => p.value);
  let min = Math.min(...vals), max = Math.max(...vals); const pad = (max - min) * 0.08 || 1; min -= pad; max += pad;
  const x = d => L + (dates.indexOf(d) / Math.max(1, dates.length - 1)) * (W - L - R);
  const y = v => T + (1 - (v - min) / (max - min)) * (H - T - B);
  const ticks = Array.from({ length: 5 }, (_, i) => min + ((max - min) * i) / 4);
  const xt = dates.filter((_, i) => i % Math.ceil(dates.length / 6) === 0);
  const id = 'c' + Math.random().toString(36).slice(2, 8);
  window._charts = window._charts || {};
  window._charts[id] = { dates, series, x, L, W, yFmt };
  return `<div class="rel" data-chart="${id}"><svg viewBox="0 0 ${W} ${H}" class="chart" style="height:auto">
    <g class="grid">${ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${yFmt(t)}</text>`).join('')}</g>
    ${xt.map(d => `<text x="${x(d)}" y="${H - 6}" text-anchor="middle">${d.slice(5)}</text>`).join('')}
    ${series.map(s => `<path d="${s.points.map((p, i) => `${i ? 'L' : 'M'}${x(p[xKey]).toFixed(1)},${y(p.value).toFixed(1)}`).join('')}" fill="none" stroke="${s.color}" stroke-width="2"/>`).join('')}
    <line class="hover" x1="0" x2="0" y1="${T}" y2="${H - B}" stroke="#9aa7b5" stroke-dasharray="3 3" style="display:none"/>
  </svg><div class="tip"></div></div>
  <div class="legend">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;
}
function bindCharts(root) {
  root.querySelectorAll('[data-chart]').forEach(box => {
    const c = window._charts[box.dataset.chart]; const svg = box.querySelector('svg'); const tip = box.querySelector('.tip'); const ln = svg.querySelector('.hover');
    svg.onmousemove = svg.ontouchmove = ev => {
      const pt = ev.touches ? ev.touches[0] : ev; const r = svg.getBoundingClientRect();
      const vx = ((pt.clientX - r.left) / r.width) * c.W;
      let best = c.dates[0]; for (const d of c.dates) if (Math.abs(c.x(d) - vx) < Math.abs(c.x(best) - vx)) best = d;
      ln.setAttribute('x1', c.x(best)); ln.setAttribute('x2', c.x(best)); ln.style.display = '';
      tip.style.display = 'block'; tip.style.left = Math.min(r.width - 170, (c.x(best) / c.W) * r.width + 8) + 'px'; tip.style.top = '8px';
      tip.innerHTML = `<b>${best}</b><br>` + c.series.map(s => { const p = s.points.find(q => q.date === best); return `${esc(s.name)}：${p ? c.yFmt(p.value) : DASH}`; }).join('<br>');
    };
    svg.onmouseleave = () => { tip.style.display = 'none'; ln.style.display = 'none'; };
  });
}

/* ---------- 追蹤清單（存在這台裝置的瀏覽器） ---------- */
const Watch = {
  key: 'radar.watch',
  list() { try { return JSON.parse(localStorage.getItem(this.key)) || []; } catch { return []; } },
  has(c) { return this.list().includes(c); },
  toggle(c) { const l = this.list(); const i = l.indexOf(c); if (i >= 0) l.splice(i, 1); else l.unshift(c); localStorage.setItem(this.key, JSON.stringify(l.slice(0, 200))); return i < 0; },
};

/* 搜尋框即時篩選：只更新結果區、不重建輸入框（重建會讓注音等輸入法把字重複打進去），組字中不更新 */
function liveInput(input, onChange) {
  if (!input) return;
  let timer = null, composing = false;
  const fire = () => { clearTimeout(timer); timer = setTimeout(() => onChange(input.value.trim()), 150); };
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; fire(); });
  input.addEventListener('input', e => { if (composing || e.isComposing) return; fire(); });
}
// 用同一個模板重算，只換掉指定 id 的區塊
function swapParts(html, ids) {
  const tmp = document.createElement('div'); tmp.innerHTML = html;
  for (const id of ids) { const cur = $(id), next = tmp.querySelector('#' + id); if (cur && next) cur.replaceWith(next); }
}

/* ---------- 個股動態 ---------- */
const FEED_KIND = { ann: ['重大訊息', '#b45309'], rev: ['月營收', '#1d4ed8'], fin: ['財報', '#7c3aed'], div: ['股利', '#a16207'], chip: ['籌碼', '#0f766e'], tech: ['技術面', '#be123c'], sector: ['族群', '#15803d'], news: ['新聞', '#475569'] };
const Feed = {
  data: null, news: null, tab: null, kind: 'all', q: '', shown: 80, unfold: new Set(),
  async open() {
    if (!this.data) { $('viewFeed').innerHTML = '<div class="card muted">載入中…</div>'; const [d, n] = await Promise.all([api('/api/feed').catch(e => ({ error: e.message })), api('/api/news').catch(() => ({ items: [] }))]); this.data = d; this.news = n.items || []; }
    if (!this.tab) this.tab = Watch.list().length ? 'watch' : 'all';
    this.render();
  },
  name(c) { return this.data.names[c]?.[0] || c; },
  events() {
    const d = this.data, w = new Set(Watch.list());
    let ev;
    if (this.tab === 'watch') {
      const sectors = new Set([...w].map(c => d.names[c]?.[1]).filter(Boolean));
      ev = d.events.filter(e => (e.c && w.has(e.c)) || (e.k === 'sector' && sectors.has(e.sector)));
      // 新聞：標題含追蹤股票名稱或代號
      for (const n of this.news) for (const c of w) { const nm = d.names[c]?.[0]; if ((nm && nm.length >= 2 && (n.title + (n.originalTitle || '')).includes(nm)) || (n.title || '').includes(c)) { const t = new Date(n.publishedAt); ev.push({ d: t.toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' }), t: t.toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false }), c, k: 'news', h: n.title, x: n.source, u: n.url }); } }
      ev.sort((a, b) => (b.d + (b.t || '00:00')).localeCompare(a.d + (a.t || '00:00')));
    } else ev = d.events.filter(e => e.hot);
    return ev;
  },
  card(e, i) {
    const [kl, kc] = FEED_KIND[e.k] || [e.k, '#666'];
    const nm = e.c ? this.name(e.c) : e.sector;
    const sec = e.c ? this.data.names[e.c]?.[1] : '';
    const long = e.x && e.x.length > 140, op = this.unfold.has(i);
    return `<article class="fcard" style="--kc:${kc}"><div class="fhead"><span class="fkind">${kl}</span>
      ${e.c ? `<a href="#" class="fstock" data-fstock="${esc(e.c)}"><b>${esc(nm)}</b> <span class="muted">${esc(e.c)}</span></a><span class="tiny muted">${esc(sec || '')}</span><button class="fwatch ${Watch.has(e.c) ? 'on' : ''}" data-fwatch="${esc(e.c)}" title="${Watch.has(e.c) ? '取消追蹤' : '加入追蹤'}">${Watch.has(e.c) ? '★' : '☆'}</button>` : `<b>${esc(nm || '')}</b>`}
      <span class="tiny muted ftime">${e.t ? esc(e.t) : ''}</span></div>
      <div class="fh">${e.u ? `<a href="${esc(e.u)}" target="_blank" rel="noopener">${esc(e.h)}</a>` : esc(e.h)}${e.tag ? ` <span class="badge err">${esc(e.tag)}</span>` : ''}</div>
      ${e.x ? `<div class="fx ${long && !op ? 'clip' : ''}">${esc(long && !op ? e.x.slice(0, 140) + '…' : e.x)}</div>${long ? `<button class="flink" data-fopen="${i}">${op ? '收合' : '展開全文'}</button>` : ''}` : ''}</article>`;
  },
  render() {
    const d = this.data, el = $('viewFeed');
    if (!d || d.error) { el.innerHTML = `<div class="card">動態讀取失敗：${esc(d?.error || '')}</div>`; return; }
    const w = Watch.list();
    let ev = this.events();
    const counts = {}; for (const e of ev) counts[e.k] = (counts[e.k] || 0) + 1;
    const listPart = this.listHtml(ev, w);
    const opts = Object.entries(d.names).map(([c, [n]]) => `<option value="${esc(c)} ${esc(n)}">`).join('');
    el.innerHTML = `<div class="feed-layout"><aside class="card feed-side"><h3>追蹤清單 <span class="tiny muted">${w.length} 檔</span></h3>
        <form id="fAdd" class="row" style="gap:6px"><input id="fAddQ" list="fNames" placeholder="輸入代號或名稱" autocomplete="off"><button type="submit">加入</button></form><datalist id="fNames">${opts}</datalist>
        <div class="fchips">${w.map(c => `<span class="fchip"><a href="#" data-fstock="${esc(c)}">${esc(this.name(c))} <span class="muted">${esc(c)}</span></a><button data-fwatch="${esc(c)}" title="移除">×</button></span>`).join('') || '<div class="muted small">還沒有追蹤的股票。輸入代號或名稱加入，或在動態卡片、個股面板按 ☆。</div>'}</div>
        <div class="tiny muted" style="margin-top:8px">追蹤清單只存在這台裝置的瀏覽器，不會上傳；換裝置或清除瀏覽資料要重新加入。</div></aside>
      <div class="card"><div class="row spread" style="flex-wrap:wrap;gap:8px"><div><h2>個股動態</h2><div class="tiny muted">${esc(d.from)} 至 ${esc(d.to)} · 更新 ${tFmt(d.generatedAt, 'Asia/Taipei')}</div></div>
        <div class="tabs" id="fTab"><button data-v="watch" class="${this.tab === 'watch' ? 'on' : ''}">追蹤清單</button><button data-v="all" class="${this.tab === 'all' ? 'on' : ''}">全市場精選</button></div></div>
        <div class="row" style="flex-wrap:wrap;gap:8px;margin-top:10px"><div class="tabs" id="fKind"><button data-v="all" class="${this.kind === 'all' ? 'on' : ''}">全部</button>${Object.entries(FEED_KIND).filter(([k]) => counts[k]).map(([k, [l]]) => `<button data-v="${k}" class="${this.kind === k ? 'on' : ''}">${l} ${counts[k]}</button>`).join('')}</div><input id="fSearch" placeholder="搜尋股票或關鍵字" value="${esc(this.q)}"></div>
        ${listPart}
        <div class="tiny muted" style="margin-top:10px">${esc(d.basis)}${this.tab === 'all' ? ' 全市場精選只列重大訊息、創新高或大幅變動的月營收、財報、籌碼、技術面與族群事件。' : ''}</div></div></div>`;
    const on = (id, fn) => { const x = $(id); if (x) x.onclick = e => { const b = e.target.closest('button'); if (b) fn(b.dataset.v); }; };
    on('fTab', x => { this.tab = x; this.shown = 80; this.unfold.clear(); this.render(); });
    on('fKind', x => { this.kind = x; this.shown = 80; this.unfold.clear(); this.render(); });
    liveInput($('fSearch'), q => { this.q = q; this.shown = 80; this.unfold.clear(); this.renderList(); });
    $('fAdd').onsubmit = e => { e.preventDefault(); const v = $('fAddQ').value.trim(); const code = v.split(/\s+/)[0]; const hit = d.names[code] ? code : Object.keys(d.names).find(c => d.names[c][0] === v); if (!hit) { $('fAddQ').value = ''; $('fAddQ').placeholder = '找不到，請輸入台股代號或名稱'; return; } if (!Watch.has(hit)) Watch.toggle(hit); this.render(); };
    this.bindList(el);
  },
  // 動態清單（搜尋時只重畫這一塊）
  listHtml(ev, w) {
    if (this.kind !== 'all') ev = ev.filter(e => e.k === this.kind);
    if (this.q) ev = ev.filter(e => (e.c || '').includes(this.q) || (e.c && this.name(e.c).includes(this.q)) || e.h.includes(this.q));
    const total = ev.length; ev = ev.slice(0, this.shown);
    let last = '', html = '';
    ev.forEach((e, i) => { if (e.d !== last) { last = e.d; const wd = '日一二三四五六'[new Date(e.d + 'T00:00:00+08:00').getDay()]; html += `<h4 class="fdate">${esc(e.d.slice(5).replace('-', '/'))}（${wd}）</h4>`; } html += this.card(e, i); });
    return `<div id="fListWrap"><div class="flist">${html || `<p class="muted" style="margin-top:16px">${this.tab === 'watch' && !w.length ? '先在左邊加入想追蹤的股票，這裡就會列出它們的重大訊息、月營收、財報、籌碼、技術面與相關新聞。' : '沒有符合條件的動態。'}</p>`}</div>
        ${total > ev.length ? `<button id="fMore" class="more">顯示更多（還有 ${total - ev.length} 則）</button>` : ''}</div>`;
  },
  renderList() {
    const wrap = $('fListWrap'); if (!wrap) return this.render();
    const tmp = document.createElement('div'); tmp.innerHTML = this.listHtml(this.events(), Watch.list());
    const next = tmp.firstElementChild; wrap.replaceWith(next); this.bindList(next);
  },
  bindList(root) {
    root.querySelectorAll('[data-fwatch]').forEach(b => b.onclick = e => { e.preventDefault(); Watch.toggle(b.dataset.fwatch); this.render(); });
    root.querySelectorAll('[data-fstock]').forEach(a => a.onclick = e => { e.preventDefault(); openStock('TW', a.dataset.fstock); });
    root.querySelectorAll('[data-fopen]').forEach(b => b.onclick = () => { const i = Number(b.dataset.fopen); this.unfold.has(i) ? this.unfold.delete(i) : this.unfold.add(i); this.renderList(); });
    const more = root.querySelector('#fMore'); if (more) more.onclick = () => { this.shown += 80; this.renderList(); };
  },
};

/* ---------- 族群輪動 ---------- */
const QUAD = { 'lead-up': ['領先且轉強', '#c0392b'], 'lead-down': ['領先但轉弱', '#e08e3c'], 'lag-up': ['落後但轉強', '#2f7dd1'], 'lag-down': ['落後且轉弱', '#7b8794'] };
const Rotation = {
  data: null, ex: 'all', n: 5, pick: null, sort: null,
  async open() { if (!this.data) { $('viewRot').innerHTML = '<div class="card muted">載入中…</div>'; this.data = await api('/api/rotation').catch(e => ({ error: e.message })); } this.render(); },
  view() { return this.data?.views?.[`${this.ex}-${this.n}`]; },
  spark(trend, total) {
    const W = 96, H = 26, pts = trend.map((r, i) => r == null ? null : [4 + i * (W - 8) / Math.max(1, trend.length - 1), 3 + (r - 1) / Math.max(1, total - 1) * (H - 6)]);
    const d = pts.filter(Boolean).map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
    const last = pts.filter(Boolean).at(-1);
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="#e5e7eb"/><path d="${d}" fill="none" stroke="#1f4e8c" stroke-width="1.6"/>${last ? `<circle cx="${last[0]}" cy="${last[1]}" r="2.6" fill="#1f4e8c"/>` : ''}</svg>`;
  },
  chart(v) {
    const S = v.sectors.filter(s => s.rel != null && s.momentum != null);
    if (!S.length) return '<div class="muted">歷史資料不足，無法畫圖</div>';
    const W = 900, H = 520, L = 56, R = 20, T = 20, B = 44;
    const mx = Math.max(1, ...S.map(s => Math.abs(s.rel))) * 1.12, my = Math.max(1, ...S.map(s => Math.abs(s.momentum))) * 1.12;
    const x = val => L + (val + mx) / (2 * mx) * (W - L - R), y = val => T + (1 - (val + my) / (2 * my)) * (H - T - B);
    const maxM = Math.max(...S.map(s => s.members));
    const ticks = (m, f) => [-m, -m / 2, 0, m / 2, m].map(f);
    const label = new Set([...S].sort((a, b) => Math.hypot(b.rel / mx, b.momentum / my) - Math.hypot(a.rel / mx, a.momentum / my)).slice(0, 14).map(s => s.name));
    if (this.pick) label.add(this.pick);
    return `<svg class="quad" viewBox="0 0 ${W} ${H}" role="img" aria-label="族群輪動四象限圖">
      <rect x="${x(0)}" y="${T}" width="${W - R - x(0)}" height="${y(0) - T}" fill="#fdf0ee"/><rect x="${L}" y="${T}" width="${x(0) - L}" height="${y(0) - T}" fill="#eef5fd"/>
      <rect x="${x(0)}" y="${y(0)}" width="${W - R - x(0)}" height="${H - B - y(0)}" fill="#fdf6ec"/><rect x="${L}" y="${y(0)}" width="${x(0) - L}" height="${H - B - y(0)}" fill="#f3f4f6"/>
      ${ticks(mx, v2 => `<line x1="${x(v2)}" y1="${T}" x2="${x(v2)}" y2="${H - B}" stroke="#e5e7eb"/><text x="${x(v2)}" y="${H - B + 16}" text-anchor="middle" class="ax">${v2 > 0 ? '+' : ''}${v2.toFixed(1)}</text>`).join('')}
      ${ticks(my, v2 => `<line x1="${L}" y1="${y(v2)}" x2="${W - R}" y2="${y(v2)}" stroke="#e5e7eb"/><text x="${L - 6}" y="${y(v2) + 4}" text-anchor="end" class="ax">${v2 > 0 ? '+' : ''}${v2.toFixed(1)}</text>`).join('')}
      <line x1="${x(0)}" y1="${T}" x2="${x(0)}" y2="${H - B}" stroke="#94a3b8" stroke-width="1.5"/><line x1="${L}" y1="${y(0)}" x2="${W - R}" y2="${y(0)}" stroke="#94a3b8" stroke-width="1.5"/>
      <text x="${W - R - 6}" y="${T + 16}" text-anchor="end" class="ql" fill="${QUAD['lead-up'][1]}">領先且轉強</text><text x="${L + 6}" y="${T + 16}" class="ql" fill="${QUAD['lag-up'][1]}">落後但轉強</text>
      <text x="${W - R - 6}" y="${H - B - 8}" text-anchor="end" class="ql" fill="${QUAD['lead-down'][1]}">領先但轉弱</text><text x="${L + 6}" y="${H - B - 8}" class="ql" fill="${QUAD['lag-down'][1]}">落後且轉弱</text>
      <text x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle" class="ax">相對強弱（族群 − 大盤，百分點）→</text>
      <text transform="translate(14 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle" class="ax">動能（較 ${esc(v.pastDate || '')} 的變化）→</text>
      ${S.map(s => { const r = 5 + 13 * Math.sqrt(s.members / maxM), on = this.pick === s.name; return `<g class="dot" data-rpick="${esc(s.name)}"><circle cx="${x(s.rel)}" cy="${y(s.momentum)}" r="${r}" fill="${QUAD[s.quadrant]?.[1] || '#999'}" fill-opacity="${on ? 0.95 : 0.55}" stroke="${on ? '#111' : '#fff'}" stroke-width="${on ? 2.5 : 1}"><title>${esc(s.name)}：相對 ${sgn(s.rel, 2, '')}、動能 ${sgn(s.momentum, 2, '')}</title></circle>${label.has(s.name) ? `<text x="${x(s.rel)}" y="${y(s.momentum) - r - 3}" text-anchor="middle" class="dl">${esc(s.name)}</text>` : ''}</g>`; }).join('')}
    </svg>`;
  },
  detail(v) {
    const s = v.sectors.find(x => x.name === this.pick);
    if (!s) return `<div class="muted small">點圖上的圓點或下表的族群，看明細。圓點大小＝成員檔數。</div>`;
    const per = this.n === 1 ? 'day' : String(this.n);
    return `<div class="rot-detail"><div class="row spread"><h3>${esc(s.name)} <span class="badge" style="color:${QUAD[s.quadrant]?.[1]};border-color:${QUAD[s.quadrant]?.[1]}">${QUAD[s.quadrant]?.[0] || DASH}</span></h3><button data-rgo="${esc(s.name)}" data-per="${per}">在族群看板查看成員 →</button></div>
      <div class="grid4"><div>${this.n} 日族群報酬<b class="${cls(s.ret)}">${sgn(s.ret)}</b></div><div>相對大盤<b class="${cls(s.rel)}">${sgn(s.rel, 2, ' 個百分點')}</b><span class="tiny muted">${esc(v.pastDate)} 時 ${sgn(s.relPast, 2, '')}</span></div><div>動能<b class="${cls(s.momentum)}">${sgn(s.momentum, 2, ' 個百分點')}</b></div><div>名次<b>${s.rank} / ${v.sectors.length}</b><span class="tiny muted">${s.rankChange == null ? '' : s.rankChange > 0 ? `較 ${esc(v.pastDate)} 上升 ${s.rankChange} 名` : s.rankChange < 0 ? `較 ${esc(v.pastDate)} 下降 ${-s.rankChange} 名` : '名次不變'}</span></div>
      <div>上漲家數<b>${s.up} / ${s.members}</b></div><div>成交值占比<b>${s.share != null ? fmt(s.share, 2) + '%' : DASH}</b><span class="tiny muted">較前 5 日平均 ${sgn(s.shareChange, 2, ' 個百分點')}</span></div></div>
      <div class="small" style="margin-top:6px">名次走勢（${esc(v.trendDates[0])} → ${esc(v.trendDates.at(-1))}）：${s.trend.map(r => r ?? DASH).join(' → ')}</div></div>`;
  },
  table(v) {
    const total = v.sectors.length;
    let rows = v.sectors.slice();
    if (this.sort) { const { key, dir } = this.sort; rows.sort((a, b) => ((a[key] ?? -Infinity) - (b[key] ?? -Infinity)) * dir); }
    const th = (k, l) => `<th class="sortable" data-rsort2="${k}">${l}${this.sort?.key === k ? (this.sort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
    const chg = c => c == null ? DASH : c > 0 ? `<span class="up">▲${c}</span>` : c < 0 ? `<span class="down">▼${-c}</span>` : '—';
    return `<div class="scroll" style="max-height:none"><table><thead><tr>${th('rank', '名次')}<th class="l">族群</th>${th('rankChange', '5 日名次變化')}<th>6 日名次走勢</th>${th('rel', '相對大盤')}${th('momentum', '動能')}${th('ret', `${this.n} 日報酬`)}<th>上漲／成員</th>${th('share', '成交值占比')}<th class="l">象限</th></tr></thead><tbody>
      ${rows.map(s => `<tr class="click ${this.pick === s.name ? 'on' : ''}" data-rpick="${esc(s.name)}"><td class="num">${s.rank}</td><td class="l"><b>${esc(s.name)}</b></td><td class="num">${chg(s.rankChange)}</td><td>${this.spark(s.trend, total)}</td><td class="num ${cls(s.rel)}">${sgn(s.rel, 2, '')}</td><td class="num ${cls(s.momentum)}">${sgn(s.momentum, 2, '')}</td><td class="num ${cls(s.ret)}">${sgn(s.ret)}</td><td class="num">${s.up}/${s.members}</td><td class="num">${s.share != null ? fmt(s.share, 2) + '%' : DASH} <span class="tiny ${cls(s.shareChange)}">${s.shareChange != null ? sgn(s.shareChange, 2, '') : ''}</span></td><td class="l small" style="color:${QUAD[s.quadrant]?.[1]}">${QUAD[s.quadrant]?.[0] || DASH}</td></tr>`).join('')}</tbody></table></div>
      <div class="tiny muted">名次走勢：越上面名次越前面（第 1 名在最上）。相對大盤、動能單位為百分點。</div>`;
  },
  render() {
    const d = this.data, el = $('viewRot');
    if (!d || d.error) { el.innerHTML = `<div class="card">族群輪動資料讀取失敗：${esc(d?.error || '')}</div>`; return; }
    const v = this.view();
    const tabs = (id, list, cur) => `<div class="tabs" id="${id}">${list.map(([k, l]) => `<button data-v="${k}" class="${String(cur) === String(k) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    el.innerHTML = `<div class="card"><div class="row spread"><div><h2>台股族群輪動</h2><div class="tiny muted">哪些族群正在轉強、哪些在退潮。依每日官方收盤計算，盤後更新。</div></div>
      <div class="row" style="gap:8px;flex-wrap:wrap">${tabs('rotEx', [['all', '上市＋上櫃'], ['tse', '上市'], ['otc', '上櫃']], this.ex)}${tabs('rotN', [[1, '1 日'], [5, '5 日'], [20, '20 日'], [60, '60 日']], this.n)}</div></div>
      ${v ? `<div class="meta" style="margin-top:8px"><span>資料日 <b>${esc(v.date)}</b></span><span>動能比較日 <b>${esc(v.pastDate || DASH)}</b></span><span>大盤基準（等權）${this.n} 日 <b class="${cls(v.market)}">${sgn(v.market)}</b></span><span>族群數 <b>${v.sectors.length}</b></span><span>歷史 <b>${d.historyDays}</b> 個交易日</span></div>
      <div class="rot-grid"><div>${this.chart(v)}</div><div>${this.detail(v)}
        <div class="legend small" style="margin-top:10px">${Object.entries(QUAD).map(([k, [l, c]]) => `<div><span style="background:${c}"></span>${l}　${v.sectors.filter(s => s.quadrant === k).length} 個</div>`).join('')}</div></div></div>
      <h3 style="margin-top:14px">族群排名</h3>${this.table(v)}` : '<p class="muted">這個組合的歷史資料不足。</p>'}
      <details class="explain" style="margin-top:12px"><summary>計算方式</summary>${Object.values(d.basis || {}).map(t => `<div>${esc(t)}</div>`).join('')}</details></div>`;
    const on = (id, fn) => { const x = $(id); if (x) x.onclick = e => { const b = e.target.closest('button'); if (b) fn(b.dataset.v); }; };
    on('rotEx', x => { this.ex = x; this.render(); });
    on('rotN', x => { this.n = Number(x); this.render(); });
    el.querySelectorAll('[data-rpick]').forEach(g => g.onclick = () => { this.pick = this.pick === g.dataset.rpick ? null : g.dataset.rpick; this.render(); if (this.pick && window.innerWidth < 900) el.querySelector('.rot-detail')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
    el.querySelectorAll('[data-rsort2]').forEach(th => th.onclick = () => { const k = th.dataset.rsort2; this.sort = this.sort?.key === k ? { key: k, dir: -this.sort.dir } : { key: k, dir: k === 'rank' ? 1 : -1 }; this.render(); });
    el.querySelectorAll('[data-rgo]').forEach(b => b.onclick = () => {
      state.market = 'TW'; state.sector = b.dataset.rgo; state.period = b.dataset.per; state.exchange = this.ex; state.display = 'board'; state.expanded.add(b.dataset.rgo);
      [...$('marketTabs').children].forEach(x => x.classList.toggle('on', x.dataset.m === 'TW'));
      setView('monitor'); loadMarket(true).then(() => document.querySelector('.boards')?.scrollIntoView({ behavior: 'smooth' }));
    });
  },
};

const Post = {
  tab: 'ratio', exEtf: false, range: 90, totals: null, series: null, ranking: null, rq: '', risk: 'all', top: 100, sort: { key: 'ratio', dir: 1 }, adminMsg: '',
  async open() { await this.load(); this.render(); },
  async load() {
    const [t, s, r] = await Promise.all([api('/api/margin/totals?n=60').catch(e => ({ error: e.message, rows: [] })), api('/api/margin/series').catch(e => ({ error: e.message, series: [] })), api('/api/margin/ranking').catch(e => ({ error: e.message, rows: [] }))]);
    this.totals = t; this.series = s; this.ranking = r;
  },
  cut(points) { if (!this.range) return points; const last = points.at(-1)?.date; if (!last) return points; const from = new Date(Date.parse(last) - this.range * 86400000).toISOString().slice(0, 10); return points.filter(p => p.date >= from); },
  ratioTab() {
    const S = Object.fromEntries((this.series.series || []).map(s => [s.id, s]));
    const lines = this.exEtf ? [['wantgoo-tse-exetf', '#1f4e8c'], ['wantgoo-otc-exetf', '#c2410c']] : [['twse-market', '#b82840']];
    const series = lines.map(([id, color]) => ({ id, color, name: S[id]?.name || id, points: this.cut(S[id]?.points || []), meta: S[id] }));
    const lastPts = series.map(s => s.points.at(-1));
    return `<div class="row spread"><div class="row"><div class="tabs" id="exEtf"><button data-v="0" class="${!this.exEtf ? 'on' : ''}">證交所全市場</button><button data-v="1" class="${this.exEtf ? 'on' : ''}">扣除 ETF（上市＋上櫃）</button></div>
      <div class="tabs" id="range">${[[30, '1 月'], [90, '3 月'], [180, '6 月'], [365, '1 年'], [0, '全部']].map(([v, l]) => `<button data-v="${v}" class="${this.range === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="row">${series.map(s => `<a class="small" href="${csvUrl('series', s.id)}" download>下載 ${esc(s.name)} CSV</a>`).join('')}</div></div>
      <div class="stats" style="grid-template-columns:repeat(${series.length},1fr)">${series.map((s, i) => `<div class="stat"><div class="k">${esc(s.name)}</div><div class="v num">${lastPts[i] ? fmt(lastPts[i].value, 2) + '%' : DASH}</div><div class="tiny muted">資料日期 ${esc(lastPts[i]?.date || DASH)} · ${esc(s.meta?.source || '')}</div></div>`).join('')}</div>
      ${lineChart({ series, yFmt: v => fmt(v, 0) + '%' })}
      ${series.map(s => `<div class="tiny muted">${esc(s.name)}：${esc(s.meta?.basis || '')}；最後更新 ${s.meta?.updatedAt ? tFmt(s.meta.updatedAt, 'Asia/Taipei') : DASH}</div>`).join('')}
      ${this.exEtf && series.every(s => !s.points.length) ? '<div class="explain">玩股網資料需授權，雲端連線也被其防護擋下。授權就緒前，請由管理者以 CSV（date,value）匯入兩條序列。</div>' : ''}
      ${this.adminBox('series')}`;
  },
  totalsTab() {
    const t = this.totals; const rows = t.rows || [];
    const ten = rows.slice(0, 10);
    const pts = rows.slice().reverse();
    return `<div class="row spread"><div><h3>融資餘額（近 10 個交易日）</h3><div class="tiny muted">${esc(t.basis || '')}</div></div><a class="small" href="${csvUrl('totals')}" download>下載 CSV</a></div>
      <div class="scroll" style="max-height:none;margin-top:8px"><table><thead><tr><th class="l">日期</th><th>上市（億元）</th><th>上櫃（億元）</th><th>合計（億元）</th><th>較前一交易日（億元）</th></tr></thead><tbody>
      ${ten.map(r => `<tr><td class="l">${esc(r.date)}</td><td class="num">${fmt(r.twse, 2)}</td><td class="num">${fmt(r.tpex, 2)}</td><td class="num"><b>${fmt(r.total, 2)}</b>${r.complete ? '' : ' <span class="badge warn">缺一市場</span>'}</td><td class="num ${cls(r.change)}">${sgn(r.change, 2, '')}</td></tr>`).join('') || `<tr><td colspan="5" class="l muted">${DASH}</td></tr>`}</tbody></table></div>
      <h3 style="margin-top:14px">融資餘額走勢（億元）</h3>
      ${lineChart({ series: [{ name: '合計', color: '#1f4e8c', points: pts.filter(r => r.total != null).map(r => ({ date: r.date, value: r.total })) }, { name: '上市', color: '#b82840', points: pts.filter(r => r.twse != null).map(r => ({ date: r.date, value: r.twse })) }, { name: '上櫃', color: '#c2410c', points: pts.filter(r => r.tpex != null).map(r => ({ date: r.date, value: r.tpex })) }], yFmt: v => fmt(v, 0) })}
      <div class="meta" style="margin-top:6px"><span>排程 <b>工作日台灣時間 21:00，未公布或失敗時 21:30、22:00、22:30、23:30 補查</b></span><span>最後成功 <b>${t.status?.lastSuccess ? tFmt(t.status.lastSuccess, 'Asia/Taipei') : DASH}</b></span>${t.status?.lastError ? `<span class="badge warn" title="${esc(t.status.lastError)}">最近一次：${esc(t.status.lastError)}</span>` : ''}</div>`;
  },
  rankingTab() {
    const r = this.ranking;
    let rows = (r.rows || []).slice();
    if (this.rq) { const q = this.rq.toLowerCase(); rows = rows.filter(x => x.code.includes(q) || String(x.name).toLowerCase().includes(q)); }
    if (this.risk === 'lt130') rows = rows.filter(x => x.ratio < 130); else if (this.risk === 'mid') rows = rows.filter(x => x.ratio >= 130 && x.ratio <= 150); else if (this.risk === 'gt150') rows = rows.filter(x => x.ratio > 150);
    const { key, dir } = this.sort;
    rows.sort((a, b) => ((a[key] ?? -Infinity) > (b[key] ?? -Infinity) ? 1 : (a[key] ?? -Infinity) < (b[key] ?? -Infinity) ? -1 : 0) * dir);
    rows = rows.slice(0, this.top);
    const th = (k, l, left) => `<th class="sortable ${left ? 'l' : ''}" data-rsort="${k}">${l}${key === k ? (dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
    return `<div class="row spread"><div><h3>融資維持率最低 TOP 100</h3><div class="tiny muted">上市＋上櫃普通股 · 融資餘額 ≥ 1,000 張 · 依推估維持率由低到高</div></div><a class="small" href="${csvUrl('ranking')}" download>下載 CSV</a></div>
      <div class="meta" style="margin:8px 0"><span>資料日期 <b>${esc(r.date || DASH)}</b></span><span>最後成功 <b>${r.updatedAt ? tFmt(r.updatedAt, 'Asia/Taipei') : DASH}</b></span><span>筆數 <b>${r.count ?? DASH}</b></span><span>低於 130% <b class="up">${r.below130 ?? DASH}</b> 檔</span><span>來源 <b>${esc(r.source || DASH)}</b></span>${r.status?.lastError ? `<span class="badge warn" title="${esc(r.status.lastError)}">最近一次：${esc(r.status.lastError)}</span>` : ''}</div>
      <div class="row"><input type="search" id="rq" placeholder="代號／名稱" value="${esc(this.rq)}">
        <div class="tabs" id="top">${[20, 50, 100].map(n => `<button data-v="${n}" class="${this.top === n ? 'on' : ''}">前 ${n}</button>`).join('')}</div>
        <div class="tabs" id="risk">${[['all', '全部'], ['lt130', '<130%'], ['mid', '130%–150%'], ['gt150', '>150%']].map(([v, l]) => `<button data-v="${v}" class="${this.risk === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="scroll" id="rqRows" style="margin-top:8px"><table><thead><tr>${th('rank', '名次', 1)}${th('code', '代號', 1)}${th('name', '名稱', 1)}${th('ratio', '維持率')}${th('close', '收盤價')}${th('cost', '推估成本')}${th('balance', '融資餘額（張）')}${th('change1', '單日增減')}${th('change20', '近 20 日增減')}${th('industry', '產業', 1)}</tr></thead>
      <tbody>${rows.map(x => `<tr><td class="l">${x.rank}</td><td class="l"><a href="#" data-stock="${esc(x.code)}">${esc(x.code)}</a></td><td class="l">${esc(x.name)}</td><td class="num ${x.ratio < 130 ? 'up' : ''}"><b>${fmt(x.ratio, 1)}%</b></td><td class="num">${fmt(x.close, 2)}</td><td class="num">${fmt(x.cost, 2)}</td><td class="num">${fmt(x.balance, 0)}</td><td class="num ${cls(x.change1)}">${sgn(x.change1, 0, '')}</td><td class="num ${cls(x.change20)}">${sgn(x.change20, 0, '')}</td><td class="l small">${esc(x.industry)}</td></tr>`).join('') || `<tr><td colspan="10" class="l muted">${DASH} 目前沒有排行資料</td></tr>`}</tbody></table></div>
      <div class="explain">${esc(r.note || '')}。推估成本以近 60 個交易日融資餘額變化推算：增加日以當日收盤新增一批，下跌日的減少先扣成本最高的批次（模擬追繳），其他減少按比例；融資成數上市 6 成、上櫃 5 成。ToAlpha 僅作功能參考，未使用其資料。</div>
      ${(r.log || []).length ? `<details style="margin-top:8px"><summary class="small">更新紀錄</summary>${r.log.map(l => `<div class="tiny">${tFmt(l.at, 'Asia/Taipei')} · ${esc(l.source)} · ${l.ok === false ? `<span class="badge err">失敗</span> ${esc((l.errors || []).join('；'))}` : `資料日 ${esc(l.date)} · ${l.count} 筆 · <130% ${l.below130} 檔`}</div>`).join('')}</details>` : ''}
      ${this.adminBox('ranking')}`;
  },
  adminBox(kind) {
    if (STATIC) return `<details class="admin"><summary>管理者：CSV 匯入與手動更新（免費版）</summary><div class="small" style="margin-top:6px">
      1. 在 GitHub repo 的 <code>imports/</code> 資料夾上傳 CSV：${kind === 'ranking' ? '<code>margin-ranking.csv</code>（date,code,name,ratio,close,cost,balance,change1,change20,industry）' : '<code>wantgoo-tse-exetf.csv</code>、<code>wantgoo-otc-exetf.csv</code>（date,value）'}。<br>
      2. 到 Actions 的「更新網站」按 Run workflow（或等下一次排程）。驗證失敗不會替換現有資料，錯誤會出現在下方更新紀錄。</div></details>`;
    return `<details class="admin"><summary>管理者：CSV 匯入與手動更新</summary>
      <div class="row" style="margin-top:8px"><input type="password" id="admTok" placeholder="管理者權杖" value="${esc(sessionStorage.getItem('admTok') || '')}">
      ${kind === 'series' ? `<select id="admSeries"><option value="wantgoo-tse-exetf">上市（扣除 ETF）</option><option value="wantgoo-otc-exetf">上櫃（扣除 ETF）</option></select>` : ''}
      <input type="file" id="admFile" accept=".csv,text/csv"><button id="admUpload">匯入 CSV</button>
      ${kind === 'ranking' ? '<button id="admRun">手動更新排行</button>' : '<button id="admRun">手動重算證交所序列</button>'}</div>
      <div class="tiny muted">${kind === 'ranking' ? 'CSV 欄位：date,code,name,ratio,close,cost,balance,change1,change20,industry。驗證股票不重複、日期相同、數值有效、餘額 ≥ 1,000 張且依維持率由低到高；任一錯誤即不替換現有排行。' : 'CSV 欄位：date,value（YYYY-MM-DD, 百分比數值）。'}</div>
      <div id="admMsg">${this.adminMsg}</div></details>`;
  },
  fundTab(kind) {
    const f = this.fund; if (!f) return '<p class="muted">載入中…</p>';
    if (f.error) return `<p class="muted">讀取失敗：${esc(f.error)}</p>`;
    const fs = this.fs; fs.top = fs.top || 50; fs.filter = fs.filter || 'all';
    const pp = (n, d = 2) => n == null ? DASH : `<span class="${cls(n)}">${sgn(n, d, '')}</span>`;
    const lot = x => x == null ? DASH : `<span class="${cls(x)}">${x > 0 ? '+' : ''}${x.toLocaleString('zh-TW')}</span>`;
    const st = x => !x ? DASH : `<span class="${cls(x)}">${x > 0 ? '連' + x + '買' : '連' + (-x) + '賣'}</span>`;
    const pctTxt = (x, inv) => x == null ? DASH : `${Math.round(inv ? 100 - x : x)}%`;
    const streak = n => n ? (n >= 35 ? '35+' : n) : '';
    const last = s => s?.lastSuccess ? tFmt(s.lastSuccess, 'Asia/Taipei') : DASH;
    const CFG = {
      revenue: {
        meta: f.revenue, has: r => r.yoy != null,
        filters: [['all', '全部'], ['high', '創新高'], ['high3', '連續 3 個月以上創新高'], ['yoy6', '連續年增 6 個月以上']],
        pass: { high: r => r.newHigh, high3: r => r.highStreak >= 3, yoy6: r => r.yoyStreak >= 6 },
        sort: () => ({ key: fs.filter.startsWith('high') ? 'highStreak' : 'yoy', dir: -1 }),
        head: m => `<span>資料月份 <b>${esc((m.month || DASH).replace('-', '/'))}</b></span><span>已公布 <b>${m.reported ?? DASH}</b> 家</span><span>創新高 <b class="up">${m.newHighs ?? DASH}</b> 家</span><span>已收錄 <b>${m.months}</b> 個月</span><span>最後成功 <b>${last(m.status)}</b></span>`,
        secFilter: x => x.reported, secSort: (a, b) => (b.yoyMedian ?? -1e9) - (a.yoyMedian ?? -1e9),
        secHead: '<th>已公布</th><th>年增中位數</th><th>年增家數</th><th>創新高</th><th>連續 3 月新高</th>',
        secCells: x => `<td class="num">${x.reported}/${x.count}</td><td class="num">${pp(x.yoyMedian, 1)}%</td><td class="num">${x.yoyPositive}</td><td class="num">${x.newHighs ? `<b class="up">${x.newHighs}</b>` : 0}</td><td class="num">${x.streak3 || 0}</td>`,
        cols: [['rev', '月營收（億元）'], ['yoy', '年增率'], ['mom', '月增率'], ['cumYoy', '累計年增'], ['yoyStreak', '連續年增（月）'], ['highStreak', '連續創新高（月）']],
        cells: r => `<td class="num">${r.rev != null ? fmt(r.rev / 1e5, 2) : DASH}</td><td class="num">${pp(r.yoy, 1)}%</td><td class="num">${pp(r.mom, 1)}%</td><td class="num">${pp(r.cumYoy, 1)}%</td><td class="num">${streak(r.yoyStreak) || DASH}</td><td class="num">${r.newHigh ? `<span class="badge err">新高</span> ${r.highStreak > 1 ? streak(r.highStreak) : ''}` : ''}</td>`,
      },
      tdcc: {
        meta: f.tdcc, has: r => r.bigPct != null,
        filters: [['all', '全部'], ['gather', '大戶增加且人數減少'], ['bigup', '大戶比例增加'], ['bigdown', '大戶比例減少']],
        pass: { gather: r => r.bigChg1 > 0 && r.holdersChg1 < 0, bigup: r => r.bigChg1 > 0, bigdown: r => r.bigChg1 < 0 },
        sort: m => ({ key: m.weeks > 1 ? 'bigChg1' : 'bigPct', dir: -1 }),
        head: m => `<span>集保資料日 <b>${esc(m.date || DASH)}</b></span><span>比較週 <b>${esc(m.prevDate || '累積中')}</b></span><span>已收錄 <b>${m.weeks}</b> 週</span><span>最後成功 <b>${last(m.status)}</b></span>`,
        secFilter: () => true, secSort: (a, b) => (b.bigChg1Avg ?? -1e9) - (a.bigChg1Avg ?? -1e9),
        secHead: '<th>檔數</th><th>大戶比例週變化（平均）</th><th>股東人數週變化（平均）</th>',
        secCells: x => `<td class="num">${x.count}</td><td class="num">${x.bigChg1Avg != null ? pp(x.bigChg1Avg) + ' 個百分點' : DASH}</td><td class="num">${x.holdersChg1Avg != null ? sgn(x.holdersChg1Avg, 2) : DASH}</td>`,
        cols: [['bigPct', '千張大戶比例'], ['bigChg1', '週變化（百分點）'], ['bigChg4', '4 週變化'], ['holders', '股東人數'], ['holdersChg1', '人數週變化'], ['holdersChg4', '人數 4 週變化']],
        cells: r => `<td class="num">${fmt(r.bigPct, 2)}%</td><td class="num">${pp(r.bigChg1)}</td><td class="num">${pp(r.bigChg4)}</td><td class="num">${r.holders != null ? fmt(r.holders, 0) : DASH}</td><td class="num">${r.holdersChg1 != null ? sgn(r.holdersChg1, 2) : DASH}</td><td class="num">${r.holdersChg4 != null ? sgn(r.holdersChg4, 2) : DASH}</td>`,
      },
      inst: {
        meta: f.inst || {}, has: r => r.f1 != null,
        filters: [['all', '全部'], ['both', '外資投信同買'], ['t3', '投信連買 3 天以上'], ['f3', '外資連買 3 天以上'], ['fsell', '外資賣超']],
        pass: { both: r => r.f1 > 0 && r.t1 > 0, t3: r => r.tS >= 3, f3: r => r.fS >= 3, fsell: r => r.f1 < 0 },
        sort: () => ({ key: fs.filter === 't3' ? 't5' : fs.filter === 'fsell' ? 'f1' : 'f1', dir: fs.filter === 'fsell' ? 1 : -1 }),
        head: m => `<span>資料日 <b>${esc(m.date || DASH)}</b></span><span>已收錄 <b>${m.days ?? 0}</b> 個交易日</span><span>最後成功 <b>${last(m.status)}</b></span>`,
        secFilter: x => x.f1Sum != null, secSort: (a, b) => (b.f1Sum ?? -1e12) - (a.f1Sum ?? -1e12),
        secHead: '<th>檔數</th><th>外資今日</th><th>投信今日</th><th>外資近 5 日</th><th>投信近 5 日</th><th>外資買超家數</th>',
        secCells: x => `<td class="num">${x.count}</td><td class="num">${lot(x.f1Sum)}</td><td class="num">${lot(x.t1Sum)}</td><td class="num">${lot(x.f5Sum)}</td><td class="num">${lot(x.t5Sum)}</td><td class="num">${x.fBuy}/${x.count}</td>`,
        cols: [['f1', '外資'], ['t1', '投信'], ['d1', '自營商'], ['all1', '三大法人合計'], ['f5', '外資 5 日'], ['t5', '投信 5 日'], ['f20', '外資 20 日'], ['fS', '外資連續'], ['tS', '投信連續']],
        cells: r => `<td class="num">${lot(r.f1)}</td><td class="num">${lot(r.t1)}</td><td class="num">${lot(r.d1)}</td><td class="num">${lot(r.all1)}</td><td class="num">${lot(r.f5)}</td><td class="num">${lot(r.t5)}</td><td class="num">${lot(r.f20)}</td><td class="num">${st(r.fS)}</td><td class="num">${st(r.tS)}</td>`,
      },
      val: {
        meta: f.val || {}, has: r => r.pe != null || r.pb != null,
        filters: [['all', '全部'], ['pelow', '本益比兩年低檔'], ['pblow', '淨值比兩年低檔'], ['dy5', '殖利率 5% 以上'], ['pehigh', '本益比兩年高檔']],
        pass: { pelow: r => r.pePct != null && r.pePct <= 20, pblow: r => r.pbPct != null && r.pbPct <= 20, dy5: r => r.dy >= 5, pehigh: r => r.pePct != null && r.pePct >= 80 },
        sort: () => fs.filter === 'dy5' ? { key: 'dy', dir: -1 } : fs.filter === 'pblow' ? { key: 'pbPct', dir: 1 } : { key: 'pePct', dir: fs.filter === 'pehigh' ? -1 : 1 },
        head: m => `<span>資料日 <b>${esc(m.date || DASH)}</b></span><span>歷史起點 <b>${esc(m.from || DASH)}</b></span><span>已收錄 <b>${m.weeks ?? 0}</b> 週</span><span>最後成功 <b>${last(m.status)}</b></span>`,
        secFilter: x => x.peMedian != null || x.pbMedian != null, secSort: (a, b) => (a.pePctMedian ?? 1e9) - (b.pePctMedian ?? 1e9),
        secHead: '<th>檔數</th><th>本益比中位數</th><th>淨值比中位數</th><th>殖利率中位數</th><th>本益比兩年位置（中位數）</th>',
        secCells: x => `<td class="num">${x.count}</td><td class="num">${fmt(x.peMedian, 1)}</td><td class="num">${fmt(x.pbMedian, 2)}</td><td class="num">${x.dyMedian != null ? fmt(x.dyMedian, 2) + '%' : DASH}</td><td class="num">${pctTxt(x.pePctMedian)}</td>`,
        cols: [['pe', '本益比'], ['pePct', '本益比兩年位置（0%＝最低）'], ['pb', '股價淨值比'], ['pbPct', '淨值比兩年位置（0%＝最低）'], ['dy', '殖利率']],
        cells: r => `<td class="num">${fmt(r.pe, 2)}</td><td class="num">${pctTxt(r.pePct)}</td><td class="num">${fmt(r.pb, 2)}</td><td class="num">${pctTxt(r.pbPct)}</td><td class="num">${r.dy != null ? fmt(r.dy, 2) + '%' : DASH}</td>`,
      },
      fin: {
        meta: f.fin || {}, has: r => r.eps != null,
        filters: [['all', '全部'], ['roe15', 'ROE 15% 以上'], ['gm40', '毛利率 40% 以上'], ['lowdebt', '負債比 30% 以下'], ['loss', '虧損']],
        pass: { roe15: r => r.roe >= 15, gm40: r => r.gm >= 40, lowdebt: r => r.debt != null && r.debt <= 30, loss: r => r.eps < 0 },
        sort: () => fs.filter === 'gm40' ? { key: 'gm', dir: -1 } : fs.filter === 'lowdebt' ? { key: 'debt', dir: 1 } : fs.filter === 'loss' ? { key: 'eps', dir: 1 } : { key: 'roe', dir: -1 },
        head: m => `<span>財報季別 <b>${esc((m.season || DASH).replace('Q', ' Q'))}</b></span><span>已收錄 <b>${m.seasons ?? 0}</b> 季</span><span>最後成功 <b>${last(m.status)}</b></span>`,
        secFilter: x => x.finCount, secSort: (a, b) => (b.roeMedian ?? -1e9) - (a.roeMedian ?? -1e9),
        secHead: '<th>家數</th><th>ROE 中位數</th><th>毛利率中位數</th><th>營益率中位數</th><th>負債比中位數</th>',
        secCells: x => `<td class="num">${x.finCount}</td><td class="num">${x.roeMedian != null ? fmt(x.roeMedian, 1) + '%' : DASH}</td><td class="num">${x.gmMedian != null ? fmt(x.gmMedian, 1) + '%' : DASH}</td><td class="num">${x.omMedian != null ? fmt(x.omMedian, 1) + '%' : DASH}</td><td class="num">${x.debtMedian != null ? fmt(x.debtMedian, 1) + '%' : DASH}</td>`,
        cols: [['eps', '累計 EPS'], ['qEps', '單季 EPS'], ['roe', 'ROE 年化'], ['gm', '毛利率'], ['om', '營益率'], ['nm', '淨利率'], ['debt', '負債比']],
        cells: r => { const p1 = x => x != null ? fmt(x, 1) + '%' : DASH; return `<td class="num ${r.eps < 0 ? 'down' : ''}">${fmt(r.eps, 2)}</td><td class="num">${r.qEps != null ? fmt(r.qEps, 2) : DASH}</td><td class="num">${p1(r.roe)}</td><td class="num">${p1(r.gm)}</td><td class="num">${p1(r.om)}</td><td class="num">${p1(r.nm)}</td><td class="num">${p1(r.debt)}</td>`; },
      },
    };
    const c = CFG[kind], meta = c.meta;
    const pass = c.pass[fs.filter] || (() => true);
    let rows = f.rows.filter(r => c.has(r) && pass(r) && (!fs.sector || r.sector === fs.sector) && (!fs.q || r.code.includes(fs.q) || r.name.includes(fs.q)));
    const sort = fs.sort || c.sort(meta);
    rows = rows.slice().sort((a, b) => ((a[sort.key] ?? -Infinity) > (b[sort.key] ?? -Infinity) ? 1 : (a[sort.key] ?? -Infinity) < (b[sort.key] ?? -Infinity) ? -1 : 0) * sort.dir);
    if (sort.dir > 0) rows = rows.filter(r => r[sort.key] != null).concat(rows.filter(r => r[sort.key] == null)); // 升冪時無資料排最後
    const total = rows.length; rows = rows.slice(0, fs.top);
    const th = (k, l, left) => `<th class="sortable ${left ? 'l' : ''}" data-fsort="${k}">${l}${sort.key === k ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
    const secRows = f.sectors.filter(c.secFilter).slice().sort(c.secSort);
    const secTable = `<table><thead><tr><th class="l">族群</th>${c.secHead}</tr></thead><tbody>${secRows.map(x => `<tr class="click ${fs.sector === x.name ? 'on' : ''}" data-fsector="${esc(x.name)}"><td class="l">${esc(x.name)}</td>${c.secCells(x)}</tr>`).join('')}</tbody></table>`;
    const cols = `${th('code', '代號', 1)}${th('name', '名稱', 1)}${th('sector', '族群', 1)}${c.cols.map(([k, l]) => th(k, l)).join('')}`;
    return `<div class="meta">${c.head(meta)}</div><div class="tiny muted" style="margin:4px 0 8px">${esc(meta.basis || '')}</div>
      <h3>族群彙總 <span class="tiny muted">點族群可篩選下方個股${fs.sector ? `（目前：${esc(fs.sector)}，再點一次取消）` : ''}</span></h3>
      <div class="scroll" style="max-height:340px">${secTable}</div>
      <h3 style="margin-top:14px">個股</h3>
      <div class="row" style="flex-wrap:wrap;gap:8px"><input id="fq" placeholder="代號／名稱" value="${esc(fs.q || '')}"><div class="tabs" id="fFilter">${c.filters.map(([v, l]) => `<button data-v="${v}" class="${fs.filter === v ? 'on' : ''}">${l}</button>`).join('')}</div><div class="tabs" id="fTop">${[20, 50, 100, 300].map(n => `<button data-v="${n}" class="${fs.top === n ? 'on' : ''}">前 ${n}</button>`).join('')}</div><span class="tiny muted" id="fqCount">顯示 ${rows.length} / ${total} 檔</span></div>
      <div class="scroll" id="fqRows" style="margin-top:8px"><table><thead><tr><th class="l">#</th>${cols}</tr></thead><tbody>${rows.map((r, i) => `<tr><td class="l muted">${i + 1}</td><td class="l"><a href="#" data-stock="${esc(r.code)}">${esc(r.code)}</a></td><td class="l">${esc(r.name)}</td><td class="l small">${esc(r.sector)}</td>${c.cells(r)}</tr>`).join('') || '<tr><td colspan="13" class="l muted">沒有符合條件的個股</td></tr>'}</tbody></table></div>`;
  },
  render() {
    const tabs = [['ratio', '擔保維持率'], ['totals', '融資餘額'], ['ranking', '融資維持率最低 TOP 100'], ['revenue', '月營收'], ['tdcc', '集保大戶'], ['inst', '三大法人'], ['val', '估值'], ['fin', '財報']];
    $('viewPost').innerHTML = `<div class="card"><div class="row spread"><h2>盤後資料</h2><div class="tabs" id="postTabs">${tabs.map(([v, l]) => `<button data-v="${v}" class="${this.tab === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div style="margin-top:10px">${this.tab === 'ratio' ? this.ratioTab() : this.tab === 'totals' ? this.totalsTab() : this.tab === 'ranking' ? this.rankingTab() : this.fundTab(this.tab)}</div></div>`;
    const v = $('viewPost');
    bindCharts(v);
    const on = (id, fn) => { const el = $(id); if (el) el.onclick = e => { const b = e.target.closest('button'); if (b) fn(b.dataset.v); }; };
    on('postTabs', async x => { this.tab = x; this.adminMsg = ''; if (['revenue', 'tdcc', 'inst', 'val', 'fin'].includes(x) && !this.fund) { this.fund = await api('/api/fundamentals').catch(e => ({ error: e.message, rows: [], sectors: [] })); } if (['revenue', 'tdcc', 'inst', 'val', 'fin'].includes(x)) this.fs = { sort: null, top: this.fs?.top }; this.render(); });
    on('fFilter', x => { this.fs.filter = x; this.fs.sort = null; this.render(); });
    on('fTop', x => { this.fs.top = Number(x); this.render(); });
    liveInput($('fq'), q => { this.fs.q = q; swapParts(this.fundTab(this.tab), ['fqCount', 'fqRows']); this.bindRows($('fqRows')); });
    this.bindRows(v);
    v.querySelectorAll('[data-fsector]').forEach(tr => tr.onclick = () => { this.fs.sector = this.fs.sector === tr.dataset.fsector ? null : tr.dataset.fsector; this.render(); });
    on('exEtf', x => { this.exEtf = x === '1'; this.render(); });
    on('range', x => { this.range = Number(x); this.render(); });
    on('top', x => { this.top = Number(x); this.render(); });
    on('risk', x => { this.risk = x; this.render(); });
    liveInput($('rq'), q => { this.rq = q; swapParts(this.rankingTab(), ['rqRows']); this.bindRows($('rqRows')); });
    const up = $('admUpload'); if (up) up.onclick = () => this.upload();
    const run = $('admRun'); if (run) run.onclick = () => this.runJob(this.tab === 'ranking' ? 'margin-ranking' : 'margin-totals');
  },
  bindRows(v) {
    if (!v) return;
    v.querySelectorAll('[data-fsort]').forEach(th => th.onclick = () => { const k = th.dataset.fsort; const cur = this.fs.sort; this.fs.sort = cur?.key === k ? { key: k, dir: -cur.dir } : { key: k, dir: ['code', 'name', 'sector', 'holdersChg1', 'holdersChg4', 'pe', 'pePct', 'pb', 'pbPct', 'debt'].includes(k) ? 1 : -1 }; this.render(); });
    v.querySelectorAll('[data-rsort]').forEach(th => th.onclick = () => { const k = th.dataset.rsort; this.sort = this.sort.key === k ? { key: k, dir: -this.sort.dir } : { key: k, dir: k === 'ratio' || k === 'rank' ? 1 : -1 }; this.render(); });
    v.querySelectorAll('[data-stock]').forEach(a => a.onclick = e => { e.preventDefault(); openStock('TW', a.dataset.stock); });
  },
  async upload() {
    const tok = $('admTok').value; sessionStorage.setItem('admTok', tok);
    const f = $('admFile').files[0]; if (!f) { this.adminMsg = '<div class="errors">請選擇 CSV 檔</div>'; return this.render(); }
    const url = this.tab === 'ranking' ? '/api/admin/margin/ranking' : `/api/admin/margin/series/${$('admSeries').value}`;
    const r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'text/csv' }, body: await f.text() });
    const j = await r.json();
    this.adminMsg = r.ok ? `<div class="badge ok">匯入成功：${j.count ?? j.rows?.length ?? ''} 筆</div>` : `<ul class="errors">${(j.errors || [j.error]).map(e => `<li>${esc(e)}</li>`).join('')}</ul>`;
    await this.load(); this.render();
  },
  async runJob(name) {
    const tok = $('admTok').value; sessionStorage.setItem('admTok', tok);
    this.adminMsg = '<div class="small">執行中…</div>'; this.render();
    const r = await fetch(`/api/admin/run/${name}`, { method: 'POST', headers: { Authorization: `Bearer ${tok}` } });
    const j = await r.json();
    this.adminMsg = r.ok && j.ok ? `<div class="badge ok">完成：${esc(JSON.stringify(j.result))}</div>` : `<div class="errors">${esc(j.error || j.skipped || '失敗')}</div>`;
    await this.load(); this.render();
  },
};

/* ---------- 個股查詢（類財報狗）：歷史資料由瀏覽器直接向 FinMind 開放資料讀取 ---------- */
const FINMIND = 'https://api.finmindtrade.com/api/v4/data';
const SC = { blue: '#257de0', orange: '#f47230', aqua: '#00b894', ink: '#191919', ink2: '#666666', grid: '#e7e7e7', axis: '#c2c2c2' };
const RIVER = ['#cce3fd', '#b6d5f8', '#9dc8f7', '#84b9f3', '#6aabf1']; // 依序由低倍數到高倍數（同一色相、淺到深）
const ymd = d => d.toISOString().slice(0, 10);
const yearsAgo = n => { const d = new Date(); d.setFullYear(d.getFullYear() - n); return ymd(d); };
const chartW = () => Math.round(Math.max(330, Math.min(760, (document.getElementById('sqBody')?.clientWidth || 800) - 48)));
const yi = v => v == null ? DASH : Math.abs(v) >= 1e8 ? fmt(v / 1e8, 2) + ' 億' : fmt(v / 1e4, 0) + ' 萬';

// 圖表共用：一個浮動提示框，滑過或點到有 data-tip 的元素就顯示
const ChartTip = {
  el: null,
  init() {
    if (this.el) return; this.el = document.createElement('div'); this.el.className = 'ctip'; document.body.appendChild(this.el);
    const show = e => { const t = e.target.closest?.('[data-tip]'); if (!t) { this.el.style.display = 'none'; return; } this.el.innerHTML = t.dataset.tip; this.el.style.display = 'block'; const x = (e.touches?.[0]?.clientX ?? e.clientX), y = (e.touches?.[0]?.clientY ?? e.clientY); const w = this.el.offsetWidth; this.el.style.left = Math.min(innerWidth - w - 8, Math.max(8, x + 12)) + 'px'; this.el.style.top = (y + 16) + 'px'; };
    document.addEventListener('mousemove', show); document.addEventListener('touchstart', show, { passive: true });
  },
};
// 數值座標軸：取漂亮的刻度
function niceTicks(lo, hi, n = 4) {
  if (lo === hi) { hi = lo + 1; }
  const span = hi - lo, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw);
  const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step, out = [];
  for (let v = a; v <= b + step / 2; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}
// 長條圖：單一序列、正負以基準線分開；labels 是 x 軸文字，tips 是每根的提示
function svgBars({ labels, values, tips, color = SC.blue, negColor = '#9fd3b8', height = 200, yFmt = v => fmt(v, 0), every = 1 }) {
  const W = chartW(), H = height, L = 52, R = 8, T = 10, B = 26;
  const vals = values.map(v => v ?? 0), lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  const ticks = niceTicks(lo, hi); const y0 = ticks[0], y1 = ticks.at(-1);
  const sy = v => T + (1 - (v - y0) / (y1 - y0 || 1)) * (H - T - B);
  const n = values.length, bw = (W - L - R) / Math.max(1, n), gap = Math.min(2, bw * 0.2);
  let g = ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${sy(t)}" y2="${sy(t)}" stroke="${t === 0 ? SC.axis : SC.grid}"/><text x="${L - 6}" y="${sy(t) + 4}" text-anchor="end" class="ax">${yFmt(t)}</text>`).join('');
  values.forEach((v, i) => {
    const x = L + i * bw + gap / 2, w = Math.max(1, bw - gap);
    if (v != null) { const ya = sy(Math.max(0, v)), yb = sy(Math.min(0, v)); const r = Math.min(4, w / 2, Math.max(0, yb - ya)); const neg = v < 0;
      g += `<path d="${neg ? `M${x},${ya} h${w} v${yb - ya - r} a${r},${r} 0 0 1 ${-r},${r} h${-(w - 2 * r)} a${r},${r} 0 0 1 ${-r},${-r} z` : `M${x},${yb} v${-(yb - ya - r)} a${r},${r} 0 0 1 ${r},${-r} h${w - 2 * r} a${r},${r} 0 0 1 ${r},${r} v${yb - ya - r} z`}" fill="${neg ? negColor : color}"/>`; }
    g += `<rect x="${L + i * bw}" y="${T}" width="${bw}" height="${H - T - B}" fill="transparent" data-tip="${esc(tips?.[i] || '')}"/>`;
    if (i % every === 0 && labels[i] && (W >= 500 || n <= 14 || (labels.filter(Boolean).length <= 8) || i % 2 === 0)) g += `<text x="${L + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle" class="ax">${esc(labels[i])}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">${g}</svg>`;
}
// 折線圖：多序列（≤3），圖例＋末端標籤，十字線提示
function svgLines({ labels, series, tipFmt, height = 220, yFmt = v => fmt(v, 0) + '%', every = 1 }) {
  const W = chartW(), H = height, L = 52, R = 70, T = 12, B = 26;
  const all = series.flatMap(s => s.values).filter(v => v != null); if (!all.length) return '<div class="muted small">— 沒有資料</div>';
  const ticks = niceTicks(Math.min(0, ...all), Math.max(...all)); const y0 = ticks[0], y1 = ticks.at(-1);
  const n = labels.length, sx = i => L + (n > 1 ? i / (n - 1) : 0.5) * (W - L - R), sy = v => T + (1 - (v - y0) / (y1 - y0 || 1)) * (H - T - B);
  let g = ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${sy(t)}" y2="${sy(t)}" stroke="${t === 0 ? SC.axis : SC.grid}"/><text x="${L - 6}" y="${sy(t) + 4}" text-anchor="end" class="ax">${yFmt(t)}</text>`).join('');
  labels.forEach((l, i) => { if (i % every === 0) g += `<text x="${sx(i)}" y="${H - 8}" text-anchor="middle" class="ax">${esc(l)}</text>`; });
  const ends = [];
  for (const s of series) {
    let d = '', pen = false;
    s.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(v).toFixed(1)}`; pen = true; });
    g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round"/>`;
    const li = s.values.map((v, i) => v != null ? i : -1).filter(i => i >= 0).at(-1);
    if (li != null) { g += `<circle cx="${sx(li)}" cy="${sy(s.values[li])}" r="4" fill="${s.color}" stroke="#fff" stroke-width="2"/>`; ends.push({ y: sy(s.values[li]), name: s.name, x: sx(li) }); }
  }
  ends.sort((a, b) => a.y - b.y); for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 14) ends[i].y = ends[i - 1].y + 14; // 末端標籤避免重疊
  g += ends.map(e => `<text x="${e.x + 8}" y="${e.y + 4}" class="lbl">${esc(e.name)}</text>`).join('');
  const cw = (W - L - R) / Math.max(1, n - 1);
  labels.forEach((l, i) => { g += `<rect x="${sx(i) - cw / 2}" y="${T}" width="${cw}" height="${H - T - B}" fill="transparent" data-tip="${esc(tipFmt(i))}"/>`; });
  return `<div class="clegend">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div><svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">${g}</svg>`;
}

const StockPage = {
  code: null, tab: 'rev', cache: new Map(), stocks: null, state: null,
  async list() { if (!this.stocks) this.stocks = await api('/api/stocks').catch(() => []); return this.stocks; },
  async open(code) {
    ChartTip.init();
    await this.list();
    if (code) this.code = code;
    this.render();
    if (this.code) this.load(this.code);
  },
  resolve(q) {
    q = String(q || '').trim(); if (!q) return null;
    const code = q.split(/\s+/)[0];
    const s = this.stocks || [];
    return (s.find(x => x[0] === code) || s.find(x => x[1] === q) || s.find(x => x[1].includes(q)) || s.find(x => x[0].startsWith(code)))?.[0] || (/^\d{4,6}[A-Z]?$/.test(code) ? code : null);
  },
  async fm(ds, code, start) {
    const r = await fetch(`${FINMIND}?dataset=${ds}&data_id=${encodeURIComponent(code)}&start_date=${start}`);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || (j.status && j.status !== 200)) throw new Error(/limit|upper/i.test(j.msg || '') ? 'FinMind 這小時的查詢次數已用完，請一小時後再試' : `FinMind 回應錯誤（${j.msg || r.status}）`);
    return j.data || [];
  },
  async load(code) {
    this.state = { loading: true }; this.renderBody();
    try {
      let d = this.cache.get(code);
      if (!d) {
        const [fin, bs, rev, price, div, own] = await Promise.all([
          this.fm('TaiwanStockFinancialStatements', code, '2013-01-01'),
          this.fm('TaiwanStockBalanceSheet', code, yearsAgo(7)).catch(() => []),
          this.fm('TaiwanStockMonthRevenue', code, yearsAgo(11)),
          this.fm('TaiwanStockPrice', code, yearsAgo(6)),
          this.fm('TaiwanStockDividend', code, '2008-01-01').catch(() => []),
          api(`/api/fundamentals/stock?code=${encodeURIComponent(code)}`).catch(() => null),
        ]);
        d = StockData.build({ fin, bs, rev, price, div, own });
        this.cache.set(code, d);
      }
      if (this.code !== code) return;
      this.state = { data: d };
    } catch (e) { this.state = { error: e.message || String(e) }; }
    this.renderBody();
  },
  go(code) { if (!code) return; this.code = code; history.replaceState(null, '', `#stock/${code}`); this.render(); this.load(code); },
  render() {
    const el = $('viewStock'), s = this.stocks || [];
    el.innerHTML = `<div class="card"><div class="row spread" style="flex-wrap:wrap;gap:8px"><h2>個股查詢</h2>
      <form id="sqForm" class="row" style="gap:6px;flex:1;max-width:520px"><input id="sqInput" list="sqList" placeholder="輸入股票代號或公司名稱，例如 2330 或 台積電" autocomplete="off" style="flex:1"><button type="submit">查詢</button></form>
      <datalist id="sqList">${s.map(([c, n]) => `<option value="${esc(c)} ${esc(n)}">`).join('')}</datalist></div>
      <div class="tiny muted" style="margin-top:4px">歷史財報、月營收、股價與股利由 FinMind 開放資料提供（整理自公開資訊觀測站、證交所、櫃買中心），在你的瀏覽器直接讀取；每台裝置每小時約可查 50 檔。</div></div>
      <div id="sqBody"></div>`;
    $('sqForm').onsubmit = e => { e.preventDefault(); const c = this.resolve($('sqInput').value); if (!c) { $('sqInput').value = ''; $('sqInput').placeholder = '找不到，請輸入台股代號或公司名稱'; return; } $('sqInput').value = ''; this.go(c); };
    this.renderBody();
  },
  renderBody() {
    const el = $('sqBody'); if (!el) return;
    if (!this.code) { el.innerHTML = `<div class="card muted">輸入代號或名稱開始查詢。也可以在任何個股面板按「📊 完整財報」。</div>`; return; }
    const st = this.state || {};
    const info = (this.stocks || []).find(x => x[0] === this.code);
    const head = `<h2 style="margin:0">${esc(info?.[1] || this.code)} <span class="muted small">${esc(this.code)}${info ? ` · ${esc(info[2])} · ${info[3] === 'otc' ? '上櫃' : '上市'}` : ''}</span></h2>`;
    if (st.loading) { el.innerHTML = `<div class="card">${head}<p class="muted">讀取歷史資料中…</p></div>`; return; }
    if (st.error) { el.innerHTML = `<div class="card">${head}<p>讀取失敗：${esc(st.error)}</p><button id="sqRetry">重試</button></div>`; $('sqRetry').onclick = () => { this.cache.delete(this.code); this.load(this.code); }; return; }
    const d = st.data; if (!d) { el.innerHTML = ''; return; }
    const tabs = [['rev', '月營收'], ['eps', 'EPS'], ['margin', '獲利能力'], ['q', '季報'], ['y', '年報'], ['river', '本益比河流圖'], ['div', '股利']];
    const k = d.key;
    const kv = (l, v, sub) => `<div class="stat"><span class="small muted">${l}</span><b>${v}</b>${sub ? `<span class="tiny muted">${sub}</span>` : ''}</div>`;
    el.innerHTML = `<div class="card"><div class="row spread" style="flex-wrap:wrap;gap:8px">${head}<div class="row" style="gap:6px">${Watch ? `<button class="fwatch ${Watch.has(this.code) ? 'on' : ''}" id="sqWatch">${Watch.has(this.code) ? '★ 已追蹤' : '☆ 加入追蹤'}</button>` : ''}<button id="sqDrawer">即時面板</button></div></div>
      <div class="sgrid" style="margin-top:10px">
        ${kv('收盤價', k.close != null ? fmt(k.close, 2) : DASH, k.closeDate ? `${esc(k.closeDate)}${k.chg != null ? ` <span class="${cls(k.chg)}">${sgn(k.chg)}</span>` : ''}` : '')}
        ${kv('本益比', k.pe != null ? fmt(k.pe, 2) + ' 倍' : DASH, '收盤價 ÷ 近四季 EPS')}
        ${kv('股價淨值比', k.pb != null ? fmt(k.pb, 2) + ' 倍' : DASH, k.nav != null ? `每股淨值 ${fmt(k.nav, 2)} 元` : '')}
        ${kv('殖利率', k.dy != null ? fmt(k.dy, 2) + '%' : DASH, k.cash1y != null ? `近一年現金股利 ${fmt(k.cash1y, 2)} 元` : '')}
        ${kv('近四季 EPS', k.eps4 != null ? fmt(k.eps4, 2) + ' 元' : DASH, k.eps4Prev != null ? `前一年同期 ${fmt(k.eps4Prev, 2)} 元` : '')}
        ${kv('近四季 ROE', k.roe4 != null ? fmt(k.roe4, 1) + '%' : DASH, '近四季淨利 ÷ 平均權益')}
        ${kv(`${k.revLabel || '最新'}營收年增`, k.revYoy != null ? `<span class="${cls(k.revYoy)}">${sgn(k.revYoy, 1)}</span>` : DASH, k.rev != null ? yi(k.rev) + '元' : '')}
        ${kv('最新一季毛利率', k.gm != null ? fmt(k.gm, 1) + '%' : DASH, k.season || '')}
      </div></div>
      <div class="card"><div class="tabs" id="sqTabs">${tabs.map(([v, l]) => `<button data-v="${v}" class="${this.tab === v ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div id="sqPane" style="margin-top:12px">${this.pane(d)}</div></div>`;
    $('sqTabs').onclick = e => { const b = e.target.closest('button'); if (!b) return; this.tab = b.dataset.v; this.renderBody(); };
    const w = $('sqWatch'); if (w) w.onclick = () => { const on = Watch.toggle(this.code); w.classList.toggle('on', on); w.textContent = on ? '★ 已追蹤' : '☆ 加入追蹤'; };
    $('sqDrawer').onclick = () => openStock('TW', this.code);
    el.querySelectorAll('[data-qrange]').forEach(b => b.onclick = () => { this.qRange = Number(b.dataset.qrange); this.renderBody(); });
  },
  pane(d) {
    const t = this.tab;
    const tbl = (head, rows) => `<div class="scroll"><table class="mini wide"><thead><tr>${head.map((h, i) => `<th class="${i ? '' : 'l'}">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td class="${i ? 'num' : 'l'}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    const p1 = v => v == null ? DASH : fmt(v, 1) + '%';
    const pc = v => v == null ? DASH : `<span class="${cls(v)}">${sgn(v, 1)}</span>`;
    if (t === 'rev') {
      const m = d.months.slice(-60);
      if (!m.length) return '<p class="muted">沒有月營收資料。</p>';
      const every = Math.ceil(m.length / 10);
      return `<h3>每月營收 <span class="tiny muted">近 ${m.length} 個月，單位：億元</span></h3>
        ${svgBars({ labels: m.map(x => x.m === 1 || m.length <= 24 ? `${String(x.y).slice(2)}/${x.m}` : ''), values: m.map(x => x.rev / 1e8), tips: m.map(x => `<b>${x.y}/${String(x.m).padStart(2, '0')}</b><br>營收 ${yi(x.rev)}元<br>年增 ${sgn(x.yoy, 1)}｜月增 ${sgn(x.mom, 1)}`), yFmt: v => fmt(v, v >= 100 || v === 0 ? 0 : 1), every: 1 })}
        <h3 style="margin-top:14px">營收年增率 <span class="tiny muted">與去年同月比較；紅色成長、綠色衰退</span></h3>
        ${svgBars({ labels: m.map(x => x.m === 1 || m.length <= 24 ? `${String(x.y).slice(2)}/${x.m}` : ''), values: m.map(x => x.yoy), tips: m.map(x => `<b>${x.y}/${String(x.m).padStart(2, '0')}</b><br>年增 ${sgn(x.yoy, 1)}`), color: '#e8a0aa', yFmt: v => fmt(v, 0) + '%', height: 150 })}
        ${tbl(['月份', '營收', '月增率', '年增率', '今年累計', '累計年增'], d.months.slice(-24).reverse().map(x => [`${x.y}/${String(x.m).padStart(2, '0')}`, yi(x.rev), pc(x.mom), pc(x.yoy), yi(x.cum), pc(x.cumYoy)]))}`;
    }
    const range = this.qRange || 20;
    const qs = d.quarters.slice(-range);
    const rangeBtns = `<div class="tabs" style="margin-bottom:8px">${[[12, '近 3 年'], [20, '近 5 年'], [40, '近 10 年']].map(([n, l]) => `<button data-qrange="${n}" class="${range === n ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    const ql = x => `${String(x.y).slice(2)}Q${x.q}`;
    if (t === 'eps') {
      if (!qs.length) return '<p class="muted">沒有財報資料（ETF、新上市或金融以外的特殊格式）。</p>';
      const ys = d.years.slice(-10);
      return `${rangeBtns}<h3>每季 EPS <span class="tiny muted">單季，單位：元</span></h3>
        ${svgBars({ labels: qs.map(x => x.q === 1 || qs.length <= 12 ? ql(x) : ''), values: qs.map(x => x.eps), tips: qs.map(x => `<b>${x.y} Q${x.q}</b><br>EPS ${fmt(x.eps, 2)} 元${x.epsEst ? `（估算，原始資料 ${fmt(x.epsRaw, 2)}）` : ''}${x.epsYoy != null ? `<br>年增 ${sgn(x.epsYoy, 1)}` : ''}`), yFmt: v => fmt(v, Math.abs(v) < 10 && v !== 0 ? 1 : 0) })}
        <h3 style="margin-top:14px">年度 EPS</h3>
        ${svgBars({ labels: ys.map(x => chartW() < 500 ? "'" + String(x.y).slice(2) : String(x.y)), values: ys.map(x => x.eps), tips: ys.map(x => `<b>${x.y} 年</b><br>EPS ${fmt(x.eps, 2)} 元${x.partial ? `（只有 ${x.n} 季）` : ''}`), height: 170, color: SC.blue, yFmt: v => fmt(v, Math.abs(v) < 10 && v !== 0 ? 1 : 0) })}
        ${tbl(['季別', '單季 EPS', '年增率', '近四季 EPS'], qs.slice().reverse().map(x => [`${x.y} Q${x.q}`, fmt(x.eps, 2) + (x.epsEst ? ' <span class="tiny muted" title="原始資料與淨利對不上，依淨利估算">估</span>' : ''), pc(x.epsYoy), x.eps4 != null ? fmt(x.eps4, 2) : DASH]))}
        ${qs.some(x => x.epsEst) ? '<div class="tiny muted">標「估」的第四季 EPS：原始資料和當季淨利對不上，改用「第四季淨利 × 前三季 EPS／淨利比例」估算。</div>' : ''}`;
    }
    if (t === 'margin') {
      if (!qs.length) return '<p class="muted">沒有財報資料。</p>';
      const fin = qs.every(x => x.gm == null);
      const series = fin ? [{ name: '淨利率', color: SC.aqua, values: qs.map(x => x.nm) }] : [{ name: '毛利率', color: SC.blue, values: qs.map(x => x.gm) }, { name: '營益率', color: SC.orange, values: qs.map(x => x.om) }, { name: '淨利率', color: SC.aqua, values: qs.map(x => x.nm) }];
      const roe = qs.map(x => x.roe4);
      return `${rangeBtns}<h3>三率走勢 <span class="tiny muted">單季${fin ? '；金融業沒有毛利，只看淨利率' : ''}</span></h3>
        ${svgLines({ labels: qs.map(x => x.q === 1 || qs.length <= 12 ? ql(x) : ''), series, tipFmt: i => `<b>${qs[i].y} Q${qs[i].q}</b>${series.map(s => `<br>${s.name} ${p1(s.values[i])}`).join('')}` })}
        ${roe.some(v => v != null) ? `<h3 style="margin-top:14px">ROE（近四季）</h3>${svgLines({ labels: qs.map(x => x.q === 1 || qs.length <= 12 ? ql(x) : ''), series: [{ name: 'ROE', color: SC.blue, values: roe }], tipFmt: i => `<b>${qs[i].y} Q${qs[i].q}</b><br>ROE ${p1(roe[i])}`, height: 170 })}` : ''}
        ${tbl(['季別', '毛利率', '營益率', '淨利率', 'ROE（近四季）', '負債比'], qs.slice().reverse().map(x => [`${x.y} Q${x.q}`, p1(x.gm), p1(x.om), p1(x.nm), p1(x.roe4), p1(x.debt)]))}`;
    }
    if (t === 'q' || t === 'y') {
      const cols = t === 'q' ? d.quarters.slice(-8).reverse() : d.years.filter(x => !x.partial).slice(-6).reverse();
      if (!cols.length) return '<p class="muted">沒有財報資料。</p>';
      const lab = x => t === 'q' ? `${x.y} Q${x.q}` : `${x.y}`;
      const row = (name, f, bold) => [bold ? `<b>${name}</b>` : name, ...cols.map(f)];
      const rows = [
        row('營業收入', x => yi(x.rev), 1), row('營業毛利', x => yi(x.gross)), row('營業利益', x => yi(x.op)), row('稅後淨利（母公司）', x => yi(x.net), 1), row('EPS（元）', x => x.eps != null ? `<b>${fmt(x.eps, 2)}</b>${x.epsEst ? ' <span class="tiny muted">估</span>' : ''}` : DASH),
        row('毛利率', x => p1(x.gm)), row('營益率', x => p1(x.om)), row('淨利率', x => p1(x.nm)),
        row('總資產', x => yi(x.assets), 1), row('總負債', x => yi(x.liab)), row('母公司權益', x => yi(x.equity)), row('負債比', x => p1(x.debt)), row('流動比', x => p1(x.cur)), row('每股淨值（元）', x => x.nav != null ? fmt(x.nav, 2) : DASH),
      ];
      return `<h3>${t === 'q' ? '季報（單季）' : '年報（全年）'} <span class="tiny muted">金額單位：元（億、萬）；資產負債為期末數</span></h3>${tbl([t === 'q' ? '項目＼季別' : '項目＼年度', ...cols.map(lab)], rows)}
        <div class="tiny muted" style="margin-top:6px">${t === 'q' ? '第四季為全年減前三季。' : '只列四季都有資料的完整年度。'}金融業沒有毛利與營業利益，相關欄位顯示「—」。</div>`;
    }
    if (t === 'river') return this.river(d);
    if (t === 'div') {
      const ys = d.dividends.slice(-12).reverse();
      if (!ys.length) return '<p class="muted">沒有股利紀錄。</p>';
      return `<h3>歷年股利 <span class="tiny muted">依股利所屬年度合計；殖利率＝現金股利 ÷ 該年平均股價</span></h3>
        ${svgBars({ labels: ys.slice().reverse().map(x => chartW() < 500 ? "'" + String(x.y).slice(2) : String(x.y)), values: ys.slice().reverse().map(x => x.cash), tips: ys.slice().reverse().map(x => `<b>${x.y} 年度</b><br>現金 ${fmt(x.cash, 2)} 元${x.stock ? `<br>股票 ${fmt(x.stock, 2)} 元` : ''}`), height: 170, yFmt: v => fmt(v, v === 0 ? 0 : 1) })}
        ${tbl(['股利所屬年度', '現金股利', '股票股利', '合計', '平均殖利率', '除息日'], ys.map(x => [String(x.y) + (x.parts > 1 ? ` <span class="tiny muted">（${x.parts} 次）</span>` : ''), fmt(x.cash, 2), x.stock ? fmt(x.stock, 2) : DASH, fmt(x.cash + x.stock, 2), x.yield != null ? fmt(x.yield, 2) + '%' : DASH, esc(x.exDates.join('、') || DASH)]))}`;
    }
    return '';
  },
  river(d) {
    const r = d.river;
    if (!r) return '<p class="muted">股價或財報資料不足，無法畫本益比河流圖。</p>';
    if (!r.ok) return `<p class="muted">${esc(r.reason)}</p>`;
    const W = chartW(), H = W < 500 ? 260 : 320, L = 46, R = 56, T = 12, B = 26;
    const pts = r.points, n = pts.length;
    const maxV = Math.max(...pts.map(p => Math.max(p.close, p.bands.at(-1) || 0))), ticks = niceTicks(0, maxV); const y1 = ticks.at(-1);
    const sx = i => L + (i / (n - 1)) * (W - L - R), sy = v => T + (1 - v / y1) * (H - T - B);
    let g = ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${sy(t)}" y2="${sy(t)}" stroke="${SC.grid}"/><text x="${L - 6}" y="${sy(t) + 4}" text-anchor="end" class="ax">${fmt(t, 0)}</text>`).join('');
    // 帶狀：相鄰兩條倍數線之間填色（低倍數淺、高倍數深）
    for (let b = 0; b < r.multiples.length - 1; b++) {
      const top = pts.map((p, i) => `${sx(i).toFixed(1)},${sy(p.bands[b + 1]).toFixed(1)}`), bot = pts.map((p, i) => `${sx(i).toFixed(1)},${sy(p.bands[b]).toFixed(1)}`).reverse();
      g += `<polygon points="${top.concat(bot).join(' ')}" fill="${RIVER[b]}" stroke="#fff" stroke-width="1"/>`;
    }
    r.multiples.forEach((m, b) => { const y = sy(pts[n - 1].bands[b]); g += `<text x="${W - R + 6}" y="${y + 4}" class="lbl">${m} 倍</text>`; });
    g += `<path d="${pts.map((p, i) => `${i ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(p.close).toFixed(1)}`).join('')}" fill="none" stroke="${SC.ink}" stroke-width="2"/>`;
    g += `<circle cx="${sx(n - 1)}" cy="${sy(pts[n - 1].close)}" r="4" fill="${SC.ink}" stroke="#fff" stroke-width="2"/>`;
    let lastY = '';
    pts.forEach((p, i) => { const y = p.date.slice(0, 4); if (y !== lastY && p.date.slice(5, 7) <= '01') { g += `<text x="${sx(i)}" y="${H - 8}" text-anchor="middle" class="ax">${W < 500 ? "'" + y.slice(2) : y}</text>`; } lastY = y; });
    const cw = (W - L - R) / (n - 1);
    pts.forEach((p, i) => { g += `<rect x="${sx(i) - cw / 2}" y="${T}" width="${cw}" height="${H - T - B}" fill="transparent" data-tip="${esc(`<b>${p.date}</b><br>收盤 ${fmt(p.close, 2)} 元<br>近四季 EPS ${fmt(p.eps4, 2)} 元<br>本益比 ${fmt(p.close / p.eps4, 1)} 倍<br>${r.multiples.map((m, b) => `${m} 倍：${fmt(p.bands[b], 1)}`).reverse().join('<br>')}`)}"/>`; });
    const cur = pts[n - 1], pe = cur.close / cur.eps4;
    const pos = r.multiples.findIndex(m => pe < m);
    return `<h3>本益比河流圖 <span class="tiny muted">每週收盤價（黑線）對照「近四季 EPS × 倍數」的價格帶</span></h3>
      <div class="clegend"><span><i style="background:${SC.ink}"></i>收盤價</span>${r.multiples.slice(0, -1).map((m, b) => `<span><i style="background:${RIVER[b]}"></i>${m}–${r.multiples[b + 1]} 倍</span>`).join('')}</div>
      <svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">${g}</svg>
      <p class="small">目前本益比 <b>${fmt(pe, 1)} 倍</b>（收盤 ${fmt(cur.close, 2)} 元 ÷ 近四季 EPS ${fmt(cur.eps4, 2)} 元），${pos === -1 ? `高於最上緣 ${r.multiples.at(-1)} 倍` : pos === 0 ? `低於最下緣 ${r.multiples[0]} 倍` : `位於 ${r.multiples[pos - 1]}–${r.multiples[pos]} 倍之間`}。過去 ${r.years} 年本益比區間 ${fmt(r.peMin, 1)}–${fmt(r.peMax, 1)} 倍，中位數 ${fmt(r.peMed, 1)} 倍。</p>
      <div class="tiny muted">倍數依這檔股票過去的本益比分布（第 5 到第 95 百分位）自動決定。近四季 EPS 依財報法定公布期限換算：第一到三季在季底後 45 天、第四季在隔年 3 月底後才計入。近四季虧損的期間不畫。</div>`;
  },
};

// 把 FinMind 原始資料整理成畫面要用的季、年、月與河流圖
const StockData = {
  pivot(rows) { // [{date,type,value}] -> Map(date -> {type: value})
    const m = new Map();
    for (const r of rows) { if (!m.has(r.date)) m.set(r.date, {}); m.get(r.date)[r.type] = r.value; }
    return m;
  },
  build({ fin, bs, rev, price, div, own }) {
    const fm = this.pivot(fin), bm = this.pivot(bs.filter(x => !String(x.type).endsWith('_per')));
    const pct = (a, b) => (a != null && b ? (a / b) * 100 : null);
    // 季
    const quarters = [...fm.keys()].sort().map(date => {
      const f = fm.get(date), b = bm.get(date) || {};
      const y = Number(date.slice(0, 4)), q = Math.ceil(Number(date.slice(5, 7)) / 3);
      const rev = f.Revenue ?? null, gross = f.GrossProfit ?? null, op = f.OperatingIncome ?? null;
      const net = f.EquityAttributableToOwnersOfParent ?? f.IncomeAfterTaxes ?? f.IncomeAfterTax ?? null;
      const equity = b.EquityAttributableToOwnersOfParent ?? b.Equity ?? null;
      return { date, y, q, rev, gross, op, net, eps: f.EPS ?? null, gm: gross != null ? pct(gross, rev) : null, om: gross != null && op != null ? pct(op, rev) : null, nm: pct(net, rev),
        assets: b.TotalAssets ?? null, liab: b.Liabilities ?? null, equity, debt: pct(b.Liabilities, b.TotalAssets), cur: pct(b.CurrentAssets, b.CurrentLiabilities),
        nav: equity != null && b.OrdinaryShare ? equity / (b.OrdinaryShare / 10) : null };
    }).filter(x => x.eps != null || x.rev != null);
    // 第四季 EPS 是全年減前三季推算，少數公司的原始資料算錯（例如和淨利完全對不上）；
    // 與「第四季淨利 × 前三季 EPS／淨利比例」差距超過 30% 時改用估算值並標註
    for (const x of quarters) {
      if (x.q !== 4 || x.eps == null || x.net == null) continue;
      const q123 = [1, 2, 3].map(q => quarters.find(p => p.y === x.y && p.q === q));
      if (q123.some(p => p?.eps == null || p?.net == null)) continue;
      const ne = q123.reduce((a, p) => a + p.net, 0), ee = q123.reduce((a, p) => a + p.eps, 0);
      if (!ne || Math.sign(ne) !== Math.sign(ee)) continue;
      const est = x.net * ee / ne;
      if (Math.abs(x.eps - est) > Math.max(0.3 * Math.abs(est), 0.05)) { x.epsRaw = x.eps; x.eps = Math.round(est * 100) / 100; x.epsEst = true; }
    }
    quarters.forEach((x, i) => {
      const prev4 = quarters.slice(Math.max(0, i - 3), i + 1);
      x.eps4 = prev4.length === 4 && prev4.every(p => p.eps != null) ? prev4.reduce((a, p) => a + p.eps, 0) : null;
      const ly = quarters.find(p => p.y === x.y - 1 && p.q === x.q);
      x.epsYoy = ly && ly.eps && x.eps != null && ly.eps > 0 ? (x.eps / ly.eps - 1) * 100 : null;
      const e0 = quarters[i - 4]?.equity;
      const net4 = prev4.length === 4 && prev4.every(p => p.net != null) ? prev4.reduce((a, p) => a + p.net, 0) : null;
      x.roe4 = net4 != null && x.equity ? (net4 / ((x.equity + (e0 ?? x.equity)) / 2)) * 100 : null;
    });
    // 年：四季加總，資產負債取第四季
    const byY = new Map(); for (const x of quarters) { if (!byY.has(x.y)) byY.set(x.y, []); byY.get(x.y).push(x); }
    const sum = (a, k) => a.every(x => x[k] != null) ? a.reduce((s, x) => s + x[k], 0) : null;
    const years = [...byY.entries()].map(([y, a]) => {
      const q4 = a.find(x => x.q === 4) || a.at(-1);
      const r = sum(a, 'rev'), g = sum(a, 'gross'), o = sum(a, 'op'), n = sum(a, 'net');
      return { y, n: a.length, partial: a.length < 4, rev: r, gross: g, op: o, net: n, eps: sum(a, 'eps'), gm: g != null ? pct(g, r) : null, om: g != null && o != null ? pct(o, r) : null, nm: pct(n, r), assets: q4.assets, liab: q4.liab, equity: q4.equity, debt: q4.debt, cur: q4.cur, nav: q4.nav };
    });
    // 月營收
    const mm = rev.map(x => ({ y: x.revenue_year, m: x.revenue_month, rev: x.revenue })).sort((a, b) => a.y - b.y || a.m - b.m);
    const key = (y, m) => y * 100 + m; const map = new Map(mm.map(x => [key(x.y, x.m), x]));
    mm.forEach(x => {
      const ly = map.get(key(x.y - 1, x.m)), pm = map.get(x.m === 1 ? key(x.y - 1, 12) : key(x.y, x.m - 1));
      x.yoy = ly?.rev ? (x.rev / ly.rev - 1) * 100 : null; x.mom = pm?.rev ? (x.rev / pm.rev - 1) * 100 : null;
      let c = 0, cl = 0, ok = true; for (let k = 1; k <= x.m; k++) { const a = map.get(key(x.y, k)), b = map.get(key(x.y - 1, k)); c += a?.rev || 0; if (!b) ok = false; else cl += b.rev; }
      x.cum = c; x.cumYoy = ok && cl ? (c / cl - 1) * 100 : null;
    });
    // 每週收盤
    const weeks = []; let wk = null;
    for (const p of price) { if (!p.close) continue; const d = new Date(p.date + 'T00:00:00Z'); const k = Math.floor((d.getTime() / 86400000 + 3) / 7); if (k !== wk) { weeks.push({ date: p.date, close: p.close }); wk = k; } else { weeks[weeks.length - 1] = { date: p.date, close: p.close }; } }
    const lastP = price.at(-1), prevP = price.at(-2);
    // 股利：依所屬年度（民國年）合計
    const dv = new Map();
    for (const x of div) {
      const m = String(x.year || '').match(/(\d+)/); if (!m) continue; const y = Number(m[1]) + 1911;
      const cash = (x.CashEarningsDistribution || 0) + (x.CashStatutorySurplus || 0), stock = (x.StockEarningsDistribution || 0) + (x.StockStatutorySurplus || 0);
      if (!cash && !stock) continue;
      const o = dv.get(y) || { y, cash: 0, stock: 0, parts: 0, exDates: [] }; o.cash += cash; o.stock += stock; o.parts++; if (x.CashExDividendTradingDate) o.exDates.push(x.CashExDividendTradingDate); dv.set(y, o);
    }
    const avgPrice = y => { const a = price.filter(p => p.date.startsWith(String(y + 1)) && p.close); return a.length ? a.reduce((s, p) => s + p.close, 0) / a.length : null; }; // 股利多在隔年發放，用發放年平均價
    const dividends = [...dv.values()].sort((a, b) => a.y - b.y).map(o => { const ap = avgPrice(o.y); return { ...o, cash: Math.round(o.cash * 1e4) / 1e4, stock: Math.round(o.stock * 1e4) / 1e4, yield: ap ? (o.cash / ap) * 100 : null }; });
    const lastQ = quarters.at(-1), lastM = mm.at(-1);
    const today = ymd(new Date()), yearAgo = ymd(new Date(Date.now() - 365 * 86400000));
    const cash1y = div.filter(x => (x.CashExDividendTradingDate || '') > yearAgo && (x.CashExDividendTradingDate || '') <= today).reduce((s, x) => s + (x.CashEarningsDistribution || 0) + (x.CashStatutorySurplus || 0), 0);
    const v = own?.val;
    const eps4Now = this.eps4At(quarters, today);
    return {
      quarters, years, months: mm, dividends, river: this.river(weeks, quarters),
      key: { close: lastP?.close ?? null, closeDate: lastP?.date || null, chg: lastP && prevP?.close ? (lastP.close / prevP.close - 1) * 100 : null,
        pe: v?.pe?.v ?? (eps4Now > 0 && lastP ? lastP.close / eps4Now : null), pb: v?.pb?.v ?? (lastQ?.nav && lastP ? lastP.close / lastQ.nav : null), dy: v?.dy?.v ?? (cash1y && lastP ? cash1y / lastP.close * 100 : null), nav: lastQ?.nav ?? null, cash1y: cash1y || null,
        eps4: lastQ?.eps4 ?? null, eps4Prev: quarters.find(p => p.y === (lastQ?.y ?? 0) - 1 && p.q === lastQ?.q)?.eps4 ?? null, roe4: lastQ?.roe4 ?? null, gm: lastQ?.gm ?? null, season: lastQ ? `${lastQ.y} Q${lastQ.q}` : '',
        rev: lastM?.rev ?? null, revYoy: lastM?.yoy ?? null, revLabel: lastM ? `${lastM.m} 月` : '' },
    };
  },
  // 某日能看到的近四季 EPS：季報依法定期限公布（Q1 5/15、Q2 8/14、Q3 11/14、Q4 隔年 3/31）
  avail(q) { return q.q === 4 ? `${q.y + 1}-03-31` : `${q.y}-${['05-15', '08-14', '11-14'][q.q - 1]}`; },
  eps4At(quarters, date) {
    const seen = quarters.filter(q => q.eps != null && this.avail(q) <= date);
    const last4 = seen.slice(-4);
    if (last4.length < 4) return null;
    const [a] = last4; const z = last4[3]; if ((z.y * 4 + z.q) - (a.y * 4 + a.q) !== 3) return null; // 必須是連續四季
    return last4.reduce((s, q) => s + q.eps, 0);
  },
  river(weeks, quarters) {
    if (weeks.length < 30 || quarters.length < 4) return null;
    const pts = weeks.map(w => ({ ...w, eps4: this.eps4At(quarters, w.date) })).filter(p => p.eps4 != null && p.eps4 > 0);
    if (pts.length < 26) return { ok: false, reason: '近幾年多數期間近四季 EPS 為虧損或資料不足，本益比沒有意義，所以不畫河流圖。' };
    const pes = pts.map(p => p.close / p.eps4).sort((a, b) => a - b);
    const q = f => pes[Math.min(pes.length - 1, Math.max(0, Math.round(f * (pes.length - 1))))];
    let lo = q(0.05), hi = q(0.95);
    const step = Math.max(1, Math.ceil((hi - lo) / 5));
    let start = Math.max(1, Math.floor(lo));
    const multiples = Array.from({ length: 6 }, (_, i) => start + i * step);
    for (const p of pts) p.bands = multiples.map(m => m * p.eps4);
    return { ok: true, points: pts, multiples, peMin: pes[0], peMax: pes.at(-1), peMed: pes[Math.floor(pes.length / 2)], years: Math.max(1, Math.round((Date.parse(pts.at(-1).date) - Date.parse(pts[0].date)) / 31557600000)) };
  },
};

/* ---------- 啟動 ---------- */
(function init() {
  const h = location.hash.slice(1);
  if (MARKETS[h]) { state.market = h; [...$('marketTabs').children].forEach(x => x.classList.toggle('on', x.dataset.m === h)); }
  tickClock(); loadMarket(true); loadNews(); setInterval(loadNews, 60000);
  if (['podcast', 'post', 'rotation', 'feed', 'stock'].includes(h)) setView(h);
  else if (h.startsWith('stock/')) { StockPage.code = decodeURIComponent(h.split('/')[1] || '') || null; setView('stock'); }
})();
