'use strict';
const { dir } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const store = require('../lib/store');
const { createServer } = require('../server');

let base, server;
test.before(async () => {
  // 種子資料：台股 3 檔、2 日歷史、即時報價
  store.set('tw/universe', { date: '2026-12-10', counts: { tse: 2, otc: 1 }, stocks: [
    { code: '2330', name: '台積電', market: 'tse', industry: '半導體', shares: 25e9 },
    { code: '2303', name: '聯電', market: 'tse', industry: '半導體', shares: 12e9 },
    { code: '6488', name: '環球晶', market: 'otc', industry: '半導體', shares: 0.47e9 }] });
  store.set('tw/daily/2026-12-09', { date: '2026-12-09', tse: { 2330: { close: 1000, volume: 3e7, high: 1010 }, 2303: { close: 50, volume: 5e7, high: 51 } }, otc: { 6488: { close: 400, volume: 1e6, high: 405 } }, indices: { tse: { close: 40000 } } });
  store.set('tw/daily/2026-12-10', { date: '2026-12-10', tse: { 2330: { close: 1010, volume: 3e7, high: 1020 }, 2303: { close: 51, volume: 5e7, high: 52 } }, otc: { 6488: { close: 410, volume: 1e6, high: 415 } }, indices: { tse: { close: 40400 } } });
  store.set('tw/live', { source: 'YAHOO_TW', delayMinutes: 20, fetchedAt: new Date().toISOString(), sourceTime: '2026-12-11T03:00:00Z', quotes: [
    { code: '2330', price: 1040, previousClose: 1010, volume: 6e7 }, { code: '2303', price: 50, previousClose: 51, volume: 1e7 }], missingCodes: ['6488'], indices: { tse: { close: 41000, change: 1.5 } } });
  fs.mkdirSync(path.join(dir, 'podcasts', 'episodes'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'podcasts', 'episodes', 'gooaye-1.json'), JSON.stringify({ id: 'gooaye-1', showId: 'gooaye', showName: '股癌', episodeLabel: 'EP1', title: '測試', date: '2026-12-01', sections: [{ id: 'summary', title: '1. 五分鐘摘要', items: [{ title: '台積電展望', text: '主持人談 TSMC 先進製程', time: '12:34' }] }] }));
  server = createServer();
  await new Promise(r => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const get = p => fetch(base + p).then(async r => ({ status: r.status, body: r.headers.get('content-type').includes('json') ? await r.json() : await r.text() }));

test('首頁與靜態檔', async () => {
  const r = await get('/');
  assert.equal(r.status, 200);
  assert.match(r.body, /族群雷達/);
  assert.match(r.body, /Podcast/);
  assert.match(r.body, /盤後資料/);
});

test('台股監控：當日漲跌、族群平均、缺價標示、三種時間標示', async () => {
  const { body: d } = await get('/api/market?m=TW');
  assert.equal(d.ready, true);
  const semi = d.sectors.find(s => s.name === '半導體');
  assert.equal(semi.count, 3);
  assert.ok(d.missingCodes.includes('6488'));
  for (const k of ['sourceTime', 'delayMinutes', 'lastSuccess', 'refreshSeconds']) assert.ok(k in d, k);
  const tsmc = d.rankings.change.find(r => r.code === '2330');
  assert.ok(Math.abs(tsmc.change - (1040 / 1010 - 1) * 100) < 1e-9);
});

test('指數貢獻：台股加權用前一交易日市值權重；櫃買缺報價保留權重', async () => {
  const { body } = await get('/api/index-impact?m=TW');
  const tse = body.indices.find(x => x.id === 'tse');
  assert.equal(tse.status.ok, true);
  assert.equal(tse.baseDate, '2026-12-10');
  const w2330 = (25e9 * 1010) / (25e9 * 1010 + 12e9 * 51) * 100;
  assert.ok(Math.abs(tse.pullers[0].weight - w2330) < 1e-6);
  assert.ok(Math.abs(tse.pullers[0].contribution - w2330 * (1040 / 1010 - 1)) < 1e-6);
  const otc = body.indices.find(x => x.id === 'otc');
  assert.equal(otc.missing, 1);
  assert.equal(otc.coverage, 0);
});

test('Podcast 搜尋：別名、時間碼、節目篩選', async () => {
  const { body } = await get('/api/podcasts/search?q=' + encodeURIComponent('2330'));
  assert.ok(body.total >= 1);
  assert.equal(body.results[0].time, '12:34');
  const none = await get('/api/podcasts/search?q=tsmc&show=statementdog');
  assert.equal(none.body.total, 0);
  const ep = await get('/api/podcasts/episode/gooaye-1');
  assert.equal(ep.body.title, '測試');
});

test('管理者 API：未授權 401；排行 CSV 成功與失敗；下載 CSV', async () => {
  const head = 'date,code,name,ratio,close,cost,balance,change1,change20,industry';
  const post = (p, body, tok = 'test-token') => fetch(base + p, { method: 'POST', headers: { Authorization: `Bearer ${tok}` }, body }).then(async r => ({ status: r.status, body: await r.json() }));
  assert.equal((await post('/api/admin/margin/ranking', 'x', 'wrong')).status, 401);
  const ok = await post('/api/admin/margin/ranking', `${head}\n2026-12-10,2330,台積電,125,1000,1333,5000,10,-100,半導體\n2026-12-10,2303,聯電,140,50,60,3000,,,半導體`);
  assert.equal(ok.status, 200); assert.equal(ok.body.count, 2); assert.equal(ok.body.below130, 1);
  const bad = await post('/api/admin/margin/ranking', `${head}\n2026-12-10,2330,台積電,125,1000,1333,5000,10,-100,半導體\n2026-12-10,2330,台積電,140,50,60,3000,,,半導體`);
  assert.equal(bad.status, 422); assert.ok(bad.body.errors.some(e => e.includes('重複')));
  const r = await get('/api/margin/ranking');
  assert.equal(r.body.count, 2); // 失敗未替換
  assert.match(r.body.note, /整戶擔保維持率/);
  const csv = await fetch(base + '/api/margin/ranking.csv').then(x => x.text());
  assert.match(csv, /2330,台積電,125/);
  const s = await post('/api/admin/margin/series/wantgoo-tse-exetf', 'date,value\n2026-12-09,165.2\n2026-12-10,163.1');
  assert.equal(s.status, 200);
  const series = await get('/api/margin/series');
  assert.equal(series.body.series.find(x => x.id === 'wantgoo-tse-exetf').points.length, 2);
  assert.equal((await post('/api/admin/margin/series/twse-market', 'date,value\n2026-12-09,1')).status, 422);
});

test('狀態 API 讀回執行紀錄', async () => {
  const { body } = await get('/api/status');
  assert.ok(Array.isArray(body.log));
});

test('路徑穿越被拒', async () => {
  const r = await fetch(base + '/podcast-images/..%2f..%2fserver.js');
  assert.notEqual(r.status, 200);
});
