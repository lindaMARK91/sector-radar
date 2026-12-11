'use strict';
const { fx, json } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const tw = require('../sources/tw');
const jp = require('../sources/jp');
const yahoo = require('../sources/yahoo');
const news = require('../sources/news');
const ii = require('../sources/indexImpact');
const margin = require('../sources/margin');
const { readSheet } = require('../lib/xlsx');

test('證交所／櫃買公司名單只留四碼普通股並對應產業', () => {
  const a = tw.parseCompaniesTwse(json('twse_companies.json'));
  assert.ok(a.length > 20);
  assert.ok(a.every(s => /^[1-9]\d{3}$/.test(s.code) && s.market === 'tse' && s.shares > 0));
  assert.equal(a.find(s => s.code === '1101').industry, '水泥');
  const b = tw.parseCompaniesTpex(json('tpex_companies.json'));
  assert.ok(b.every(s => s.market === 'otc'));
});

test('每日收盤：排除 ETF，保留價量', () => {
  const d = tw.parseTwseDaily(json('twse_mi_index.json'));
  assert.ok(!Object.keys(d).some(c => c.startsWith('00')));
  assert.equal(typeof d['1101'].close, 'number');
  const o = tw.parseTpexDaily(json('tpex_daily.json'));
  assert.ok(Object.keys(o).length > 10 && o['1240'].shares > 0);
  assert.equal(tw.parseTwseIndices(json('twse_mi_index.json')).tse.close, 41540.04);
  assert.ok(Object.keys(tw.parseTwseEtfCloses(json('twse_mi_index.json'))).every(c => !/^[1-9]\d{3}$/.test(c)));
});

test('JPX 名單：只收 Prime／Standard／Growth 內國股並翻譯 33 業種', () => {
  const s = jp.parseJpx(readSheet(fs.readFileSync(fx('jpx.xlsx'))));
  assert.ok(s.length > 3000 && s.length < 4000);
  assert.deepEqual([...new Set(s.map(x => x.market))].sort(), ['growth', 'prime', 'standard']);
  assert.equal(s.find(x => x.code === '1301').industry, '水產／農林');
});

test('Yahoo spark 與 chart 解析', () => {
  const q = yahoo.parseSpark(json('yahoo_spark.json'));
  const first = Object.values(q)[0];
  assert.ok(first.price > 0 && first.previousClose > 0 && first.volume > 0);
  const c = yahoo.parseChart(json('yahoo_chart_1m.json'));
  assert.ok(c.bars.length > 100 && c.meta.previousClose > 0);
});

test('野村 ETF 組成、SPY 持倉解析', () => {
  const n = ii.parseNomuraCsv(fs.readFileSync(fx('nomura_nk225.csv')));
  assert.equal(n.rows.length, 225);
  assert.equal(n.date, '2026-12-11');
  assert.equal(ii.parseNomuraCsv(fs.readFileSync(fx('nomura_topix.csv'))).rows.length, 1587);
  const s = ii.parseSpyXlsx(fs.readFileSync(fx('spy.xlsx')));
  assert.ok(s.rows.length > 500);
  assert.ok(Math.abs(s.rows.reduce((a, r) => a + r.weight, 0) - 100) < 1);
  assert.equal(s.date, '2026-12-10');
});

test('融資：證交所與櫃買金額欄位（仟元）', () => {
  const a = margin.parseTwseMargin(json('twse_margin_all.json'));
  assert.equal(a.amountK, 434052438);
  assert.equal(a.date, '2026-12-01');
  assert.ok(a.stocks['1101'].balance >= 0);
  const b = margin.parseTpexMargin(json('tpex_margin.json'));
  assert.equal(b.amountK, 134277793);
  const ms = margin.parseTwseMargin(json('twse_margin_ms.json'));
  assert.equal(ms.amountK, 433403430);
});

test('非凡 YouTube 播放清單解析與排除規則', () => {
  const items = news.parseYoutube(fs.readFileSync(fx('youtube_playlist.xml'), 'utf8'), { id: 'ustv' });
  assert.ok(items.length > 5 && items[0].url.includes('youtube.com/watch'));
  const ex = news.SOURCES.find(s => s.id === 'ustv').exclude;
  assert.ok(ex.test('【錢線百分百】20261211'));
  assert.ok(ex.test('非凡財經 直播'));
  assert.ok(!ex.test('駭客手法翻新! AI時代台灣資安產值衝749億｜非凡財經新聞｜20261211'));
});
