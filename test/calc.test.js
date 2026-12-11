'use strict';
require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const radar = require('../lib/radar');
const ii = require('../sources/indexImpact');
const margin = require('../sources/margin');
const news = require('../sources/news');
const us = require('../sources/us');
const { volumeWindows, vwap, technical } = require('../sources/insight');

const daily = (code, sector, avgVolume20 = 1000) => ({ code, name: code, sector, lastClose: 100, returns: { 1: 1, 5: 5, 20: 10, 60: 20 }, avgVolume20, high20: 105 });

test('候選門檻：漲幅 ≥3% 且量比 ≥1.5；至少 5 檔才啟動；平均只計有資料成員', () => {
  const d = [...Array(6)].map((_, i) => daily('A' + i, '半導體')).concat([daily('B0', '航運'), daily('B1', '航運')]);
  const live = [
    ...[...Array(5)].map((_, i) => ({ code: 'A' + i, price: 104, previousClose: 100, volume: 1600 })), // +4%、量比 1.6 → 候選
    { code: 'A5', price: 103, previousClose: 100, volume: 1400 }, // 量比不足
    { code: 'B0', price: 110, previousClose: 100, volume: 3000 }, // 候選但族群只有 1 檔
  ];
  const rows = radar.buildRows(d, live, { period: 'day', fraction: 1 });
  const s = radar.summarize(rows);
  assert.equal(s.candidates, 6);
  const semi = s.sectors.find(x => x.name === '半導體');
  assert.equal(semi.candidates, 5);
  assert.equal(semi.active, true);
  assert.equal(s.activeSectors, 1);
  const ship = s.sectors.find(x => x.name === '航運');
  assert.equal(ship.dataCount, 2); // B1 無即時報價時沿用最近收盤的 1 日報酬
  assert.ok(Math.abs(ship.average - (10 + 1) / 2) < 1e-9);
});

test('預估量比依盤中經過比例線性換算', () => {
  const [r] = radar.buildRows([daily('X', 'S', 1000)], [{ code: 'X', price: 103, previousClose: 100, volume: 500 }], { fraction: 0.25 });
  assert.equal(r.volumeRatio, 2);
  assert.equal(r.candidate, true);
});

test('指數貢獻＝權重×漲跌幅（百分點），缺報價保留權重', () => {
  const w = [{ code: 'A', name: 'A', weight: 50 }, { code: 'B', name: 'B', weight: 30 }, { code: 'C', name: 'C', weight: 20 }];
  const q = new Map([['A', { change: 2 }], ['B', { change: -1 }]]);
  const r = ii.computeContributions(w, q);
  assert.ok(Math.abs(r.estimate - (1 - 0.3)) < 1e-9);
  assert.equal(r.missing, 1);
  assert.equal(r.coverage, 80);
  assert.equal(r.pullers[0].code, 'A');
  assert.ok(Math.abs(r.draggers[0].contribution + 0.3) < 1e-9);
});

test('基準過期或日期無法對齊時暫停估算', () => {
  assert.equal(ii.statusFor('2026-12-10', '2026-12-11').ok, true);
  assert.equal(ii.statusFor('2026-12-04', '2026-12-11').ok, false);
  assert.match(ii.statusFor('2026-12-12', '2026-12-11').reason, /無法對齊/);
  assert.equal(ii.statusFor(null, '2026-12-11').ok, false);
});

test('融資合計：兩市場皆有值才合計；前一日缺值時增減為空', () => {
  const day = (date, a, b) => ({ date, twse: a == null ? null : { amountK: a }, tpex: b == null ? null : { amountK: b } });
  const r = margin.totalsRow(day('d2', 4.4e8, 1.3e8), day('d1', 4.3e8, 1.3e8));
  assert.ok(Math.abs(r.total - 5700) < 1e-6);
  assert.ok(Math.abs(r.change - 100) < 1e-6);
  const half = margin.totalsRow(day('d2', 4.4e8, null), day('d1', 4.3e8, 1.3e8));
  assert.equal(half.total, null); assert.equal(half.change, null); assert.equal(half.complete, false);
  assert.equal(margin.totalsRow(day('d2', 4.4e8, 1.3e8), day('d1', null, 1.3e8)).change, null);
});

test('推估融資成本：增加日新增批次；下跌日減少先扣高成本批次；其他減少按比例', () => {
  // 1000@100 + 1000@50；下跌日減 500 → 扣 100 成本批 → 500@100 + 1000@50
  assert.equal(margin.estimateCost([{ balance: 1000, close: 100 }, { balance: 2000, close: 50 }, { balance: 1500, close: 40 }]), (500 * 100 + 1000 * 50) / 1500);
  // 上漲日減少：按比例，成本不變
  assert.equal(margin.estimateCost([{ balance: 1000, close: 100 }, { balance: 2000, close: 50 }, { balance: 1000, close: 60 }]), 75);
});

const HEAD = 'date,code,name,ratio,close,cost,balance,change1,change20,industry';
test('排行 CSV 驗證：成功', () => {
  const v = margin.validateRankingCsv(`${HEAD}\n2026-12-10,2330,台積電,120.5,1000,1383,5000,10,-100,半導體\n2026-12-10,2317,鴻海,140,200,238,3000,,,其他電子`);
  assert.equal(v.ok, true); assert.equal(v.rows.length, 2); assert.equal(v.rows[1].change1, null);
});
test('排行 CSV 驗證：重複、日期不一致、數值無效、未排序、餘額不足', () => {
  const bad = margin.validateRankingCsv(`${HEAD}\n2026-12-10,2330,台積電,150,1000,1383,5000,10,-100,半導體\n2026-12-09,2330,台積電,abc,1000,1383,500,10,-100,半導體\n2026-12-10,0050,元大台灣50,120,10,10,2000,0,0,ETF`);
  assert.equal(bad.ok, false);
  const all = bad.errors.join('\n');
  for (const k of ['重複', '日期不一致', '不是有效數值', '1,000 張', '普通股代號']) assert.ok(all.includes(k), k);
  const unsorted = margin.validateRankingCsv(`${HEAD}\n2026-12-10,2330,台積電,150,1000,1383,5000,10,-100,半導體\n2026-12-10,2317,鴻海,120,200,238,3000,0,0,其他電子`);
  assert.ok(unsorted.errors.join().includes('由低到高'));
  assert.match(margin.validateRankingCsv('code,name\n2330,x').errors[0], /缺少欄位/);
});
test('排行 CSV 失敗時不替換現有排行', () => {
  margin.importRankingCsv(`${HEAD}\n2026-12-10,2330,台積電,120,1000,1383,5000,10,-100,半導體`);
  const before = require('../lib/store').get('margin/ranking');
  const r = margin.importRankingCsv(`${HEAD}\n2026-12-11,2330,台積電,x,1000,1383,5000,10,-100,半導體`);
  assert.equal(r.ok, false);
  assert.deepEqual(require('../lib/store').get('margin/ranking'), before);
  assert.equal(require('../lib/store').get('margin/ranking-log')[0].ok, false);
});

test('新聞：去重、去除過期、保留最新排序', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  const mk = (id, title, h, url) => ({ id, title, originalTitle: title, url, publishedAt: new Date(now - h * 3600e3).toISOString() });
  const out = news.merge([mk('a', '台積電 法說', 1, 'u1')], [mk('b', '台積電｜法說', 0.5, 'u2'), mk('c', '舊聞', 48, 'u3'), mk('d', '新消息', 0.1, 'u4'), mk('e', 'dup', 0.2, 'u1')], now);
  assert.deepEqual(out.map(x => x.id), ['d', 'e', 'b']); // c 過期；a 與 b 標題重複只留一則
  assert.equal(news.toTraditional('法国总理：将强行推动社会保障预算法案'), '法國總理：將強行推動社會保障預算法案');
});

test('美股分鐘欄位：滾動報酬', () => {
  const t0 = Date.parse('2026-12-10T15:00:00Z');
  const bars = [...Array(61)].map((_, i) => ({ t: t0 + i * 60000, c: 100 + i }));
  const r = us.rollingReturns(bars, 90);
  assert.ok(Math.abs(r[5] - (160 / 155 - 1) * 100) < 1e-9);
  assert.ok(Math.abs(r[60] - (160 / 100 - 1) * 100) < 1e-9);
  assert.ok(Math.abs(r.day - (160 / 90 - 1) * 100) < 1e-9);
});

test('個股調查：量能區間、VWAP、均線與突破', () => {
  const bars = [...Array(30)].map((_, i) => ({ t: i * 60000, h: 11, l: 9, c: 10, v: i === 29 ? 300 : 100 }));
  const w = volumeWindows(bars, 5);
  assert.equal(w.shares, 700); assert.equal(w.ratio, 1.4);
  assert.equal(vwap(bars), 10);
  const t = technical([...Array(60)].map((_, i) => i + 1), [...Array(60)].map((_, i) => i + 1), 70);
  assert.equal(t.high20, 60); assert.equal(t.breakout20, true); assert.equal(t.sma5, 58);
});
