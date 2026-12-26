'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./lib/config');
const store = require('./lib/store');
const views = require('./lib/views');
const jobs = require('./lib/jobs');
const ii = require('./sources/indexImpact');
const news = require('./sources/news');
const podcasts = require('./sources/podcasts');
const margin = require('./sources/margin');
const fund = require('./sources/fundamentals');
const rotation = require('./sources/rotation');
const growth = require('./sources/growth');
const swing = require('./sources/swing');
const feed = require('./sources/feed');
const { insight } = require('./sources/insight');

const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.csv': 'text/csv; charset=utf-8' };

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(data);
}
function readBody(req, limit = 5e6) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('檔案過大')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function isAdmin(req) {
  if (!config.adminToken) return false;
  const h = req.headers.authorization || '';
  return h === `Bearer ${config.adminToken}`;
}
function toCsv(rows, cols) {
  const esc = v => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return '﻿' + [cols.map(c => c[1]).join(','), ...rows.map(r => cols.map(c => esc(typeof c[0] === 'function' ? c[0](r) : r[c[0]])).join(','))].join('\n');
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  let base = PUBLIC;
  if (rel.startsWith('/podcast-images/')) { base = path.join(config.podcastDir || path.join(config.dataDir, 'podcasts'), 'images'); rel = rel.slice('/podcast-images'.length); }
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const f = path.normalize(path.join(base, rel));
  if (!f.startsWith(base)) return send(res, 403, { error: 'forbidden' });
  fs.readFile(f, (err, data) => {
    if (err) return send(res, 404, { error: 'Not found' });
    send(res, 200, data, MIME[path.extname(f)] || 'application/octet-stream', { 'Cache-Control': rel === '/index.html' ? 'no-cache' : 'public, max-age=300' });
  });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname, q = Object.fromEntries(url.searchParams);
  try {
    if (req.method === 'GET') {
      if (p === '/api/market') return send(res, 200, views.marketView(q.m || 'TW', { period: q.period || 'day', exchange: q.exchange || 'all', mode: q.mode || 'live' }));
      if (p === '/api/index-impact') return send(res, 200, { market: q.m || 'TW', indices: ii.snapshot(q.m || 'TW'), status: store.status(q.m === 'US' ? 'index-us-quotes' : q.m === 'JP' ? 'jp-live' : 'tw-live') });
      if (p === '/api/news') { const s = store.get('news/state', { items: [], sources: {} }); return send(res, 200, { items: s.items.slice(0, 80), sources: s.sources, fetchedAt: s.fetchedAt || null, translation: s.translation || null, lastSuccess: store.status('news').lastSuccess || null }); }
      if (p === '/api/stock-insight') {
        const m = q.market || 'TW';
        const v = views.marketView(m, { period: 'day' });
        const all = v.sectors?.flatMap(s => s.members) || [];
        const row = all.find(r => r.code === q.code);
        if (!row) return send(res, 404, { error: '找不到此代號' });
        const sectorRows = v.sectors.find(s => s.name === row.sector)?.members || [];
        return send(res, 200, await insight({ market: m, code: q.code, row, sectorRows, marketAverage: v.marketAverage }));
      }
      if (p === '/api/podcasts') return send(res, 200, podcasts.list(q.show || 'all'));
      if (p === '/api/podcasts/search') return send(res, 200, podcasts.search(q.q || '', { show: q.show || 'all', scope: q.scope || 'all' }));
      if (p.startsWith('/api/podcasts/episode/')) { const e = podcasts.get(decodeURIComponent(p.split('/').pop())); return e ? send(res, 200, e) : send(res, 404, { error: '找不到單集' }); }
      if (p === '/api/growth') return send(res, 200, growth.snapshot());
      if (p === '/api/swing') return send(res, 200, swing.snapshot(q.m || 'TW'));
      if (p === '/api/rotation') return send(res, 200, rotation.snapshot());
      if (p === '/api/stocks') return send(res, 200, (store.get('tw/universe')?.stocks || []).map(s => [s.code, s.name, s.industry, s.market]));
      if (p === '/api/feed') return send(res, 200, feed.build({ fundamentals: { revStats: fund.revenueStats(), tdcc: fund.tdccStats() }, rotation: rotation.snapshot() }));
      if (p === '/api/fundamentals') return send(res, 200, fund.snapshot());
      if (p === '/api/fundamentals/stock') return send(res, 200, { ...fund.stockDetail(String(q.code || '')), fin: feed.finFor(String(q.code || '')) });
      if (p === '/api/margin/totals') return send(res, 200, { rows: margin.totalsTable(Number(q.n) || 10), unit: '億元', basis: '證交所「融資金額(仟元)」今日餘額＋櫃買中心「融資金(仟元)」資餘額；兩市場皆有值才合計', status: store.status('margin-totals') });
      if (p === '/api/margin/series') { const ids = Object.keys(margin.SERIES); return send(res, 200, { series: ids.map(id => margin.getSeries(id)) }); }
      if (p === '/api/margin/series.csv') { const s = margin.getSeries(q.id); return send(res, 200, toCsv(s.points, [['date', 'date'], ['value', 'value']]), MIME['.csv'], { 'Content-Disposition': `attachment; filename="${q.id}.csv"` }); }
      if (p === '/api/margin/totals.csv') return send(res, 200, toCsv(margin.totalsTable(400), [['date', '日期'], ['twse', '上市融資餘額(億)'], ['tpex', '上櫃融資餘額(億)'], ['total', '合計(億)'], ['change', '較前一交易日(億)']]), MIME['.csv'], { 'Content-Disposition': 'attachment; filename="margin-totals.csv"' });
      if (p === '/api/margin/ranking') return send(res, 200, { ...(store.get('margin/ranking') || { rows: [] }), log: store.get('margin/ranking-log', []).slice(0, 20), status: store.status('margin-ranking'), note: '個股推估維持率＝收盤價／（推估融資成本×融資成數），與券商整戶擔保維持率（整戶擔保品市值／整戶融資金額）不同，僅供參考' });
      if (p === '/api/margin/ranking.csv') { const r = store.get('margin/ranking') || { rows: [] }; return send(res, 200, toCsv(r.rows.map(x => ({ ...x, date: r.date })), [['date', 'date'], ['code', 'code'], ['name', 'name'], ['ratio', 'ratio'], ['close', 'close'], ['cost', 'cost'], ['balance', 'balance'], ['change1', 'change1'], ['change20', 'change20'], ['industry', 'industry']]), MIME['.csv'], { 'Content-Disposition': 'attachment; filename="margin-ranking.csv"' }); }
      if (p === '/api/status') return send(res, 200, { status: store.get('meta/status', {}), log: store.get('meta/job-log', []).slice(0, Number(q.n) || 100), now: new Date().toISOString() });
      if (p.startsWith('/api/')) return send(res, 404, { error: 'Not found' });
      return serveStatic(req, res, p);
    }
    if (req.method === 'POST' && p.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return send(res, 401, { error: '需要管理者權杖（ADMIN_TOKEN）' });
      if (p.startsWith('/api/admin/run/')) return send(res, 200, await jobs.runJob(p.split('/').pop(), 'external'));
      const body = await readBody(req);
      if (p === '/api/admin/margin/ranking') { const r = margin.importRankingCsv(body); return send(res, r.ok ? 200 : 422, r); }
      if (p.startsWith('/api/admin/margin/series/')) { const r = margin.importSeriesCsv(p.split('/').pop(), body); return send(res, r.ok ? 200 : 422, r); }
      if (p === '/api/admin/index/ndx') { try { return send(res, 200, { ok: true, ...ii.importNdxCsv(body) }); } catch (e) { return send(res, 422, { ok: false, errors: [e.message] }); } }
    }
    return send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: e.message });
  }
}

function createServer() { return http.createServer(handle); }

if (require.main === module) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  createServer().listen(config.port, () => console.log(`族群雷達 http://localhost:${config.port}  資料目錄 ${config.dataDir}`));
  if (config.enableScheduler) jobs.start();
}

module.exports = { createServer, handle, toCsv };
