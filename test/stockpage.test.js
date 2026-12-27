'use strict';
require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const store = require('../lib/store');
const val = require('../sources/valuation');
const inst = require('../sources/inst');
const fx = n => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8'));

test('三大法人：證交所 T86 外資含外資自營商、單位張', () => {
  const r = inst.parseT86(fx('t86.json'));
  assert.deepStrictEqual(r['2618'], [8560, -12397, 45]);
  assert.equal(r['2330'][0], -4967); // -4,966,684 股
});

test('三大法人：櫃買欄位（外資合計、投信、自營商合計）', () => {
  const r = inst.parseTpexInst(fx('tpex_inst.json'));
  assert.deepStrictEqual(r['6488'], [937, -527, 112]);
  assert.deepStrictEqual(r['3105'], [-4672, 2907, -20]);
});

test('三大法人：累計與連續買賣天數', () => {
  const days = [[1, 5], [2, 6], [-3, 7], [4, 8], [5, 9]];
  days.forEach(([f, t], i) => store.set(`tw/inst/2026-12-0${i + 1}`, { d: `2026-12-0${i + 1}`, tse: { 9999: [f, t, 0] }, otc: {} }));
  const s = inst.instStats().stocks['9999'];
  assert.equal(s.f1, 5); assert.equal(s.f5, 9); assert.equal(s.fS, 2); assert.equal(s.tS, 5);
  assert.equal(s.history.length, 5);
});

test('估值：證交所與櫃買每日表、虧損本益比為空', () => {
  const t = val.parseTwseDay({ stat: 'OK', fields: ['證券代號', '證券名稱', '收盤價', '殖利率(%)', '股利年度', '本益比', '股價淨值比', '財報年/季'], data: [['1101', '台泥', '22.70', '4.41', 113, '-', '0.78', '114/3'], ['2330', '台積電', '1000', '1.2', 113, '25.5', '7.1', '114/3']] });
  assert.deepStrictEqual(t['1101'], [null, 4.41, 0.78]);
  assert.deepStrictEqual(t['2330'], [25.5, 1.2, 7.1]);
  assert.equal(val.parseTwseDay({ stat: '很抱歉，沒有符合條件的資料!' }), null);
  const o = val.parseTpexDay(fx('tpex_pe.json'));
  assert.ok(o['6488'][0] > 0 && o['6488'][2] > 0);
  const api = val.parseTwseOpenapi([{ Date: '1151211', Code: '1101', PEratio: '67.14', DividendYield: '3.40', PBratio: '0.75' }]);
  assert.equal(api.date, '2026-12-11'); assert.deepStrictEqual(api.rows['1101'], [67.14, 3.4, 0.75]);
});

test('估值：兩年位置百分位（每週一筆）', () => {
  // 30 週：本益比 1..29，最新一週 10 → 低於 10 的 9 週＋等於 10 的 2 週各算一半 → (9+1)/30 = 33.3%
  const base = Date.parse('2026-01-02T00:00:00Z');
  for (let i = 0; i < 30; i++) {
    const d = new Date(base + i * 7 * 86400000).toISOString().slice(0, 10);
    store.set(`tw/val/${d}`, { d, r: { 8888: [i === 29 ? 10 : i + 1, 3, 1 + i / 10] } });
  }
  const s = val.valStats().stocks['8888'];
  assert.equal(s.pe.v, 10);
  assert.ok(Math.abs(s.pe.pct - 33.33) < 0.1, String(s.pe.pct));
  assert.equal(s.pe.min, 1); assert.equal(s.pe.max, 29);
  assert.equal(s.history.length, 30);
  assert.equal(val.weekKey('2026-12-11'), '2026-12-07');
});

test('董監持股：同一法人多席只算一次、大股東分開', () => {
  const ins = require('../sources/insider');
  const rows = [
    { 資料年月: '11510', 公司代號: '6488', 職稱: '董事本人', 姓名: '中美矽晶', 目前持股: '223007864', 設質股數: '0' },
    { 資料年月: '11510', 公司代號: '6488', 職稱: '董事本人', 姓名: '中美矽晶', 目前持股: '223007864', 設質股數: '0' },
    { 資料年月: '11510', 公司代號: '6488', 職稱: '董事之法人代表人', 姓名: '甲', 目前持股: '820000', 設質股數: '100000' },
    { 資料年月: '11510', 公司代號: '6488', 職稱: '總經理本人', 姓名: '乙', 目前持股: '5000', 設質股數: '0' },
    { 資料年月: '11510', 公司代號: '6488', 職稱: '大股東本人', 姓名: '中美矽晶', 目前持股: '223007864', 設質股數: '0' },
  ];
  const a = ins.aggregateHoldings(rows);
  assert.equal(a.month, '2026-10');
  assert.deepStrictEqual(a.stocks['6488'], [223827864, 100000, 223007864]);
  const csv = '﻿出表日期,資料年月,公司代號,公司名稱,職稱,姓名,選任時持股,目前持股,設質股數\n"1151120","11510","1101","台泥","董事長本人","嘉利實業","3335997","3835997","0"\n';
  assert.equal(ins.rowsFrom(csv)[0]['姓名'], '嘉利實業');
});

test('股利：上市股利分派情形合計現金與配股', () => {
  const ins = require('../sources/insider');
  const d = ins.parseDividends([{ 公司代號: '2330', 股利年度: '115', '股利所屬年(季)度': '第3季', '董事會（擬議）股利分派日': '1151110', '決議（擬議）進度': '董事會決議', '股東配發-盈餘分配之現金股利(元/股)': '9.00000000', '股東配發-法定盈餘公積發放之現金(元/股)': '0.0', '股東配發-資本公積發放之現金(元/股)': '0.5', '股東配發-盈餘轉增資配股(元/股)': '0.0' }]);
  assert.deepStrictEqual(d['2330'][0], { y: 2026, p: '第3季', cash: 9.5, stock: 0, board: '2026-11-10', prog: '董事會決議' });
  const x = ins.parseExTpex([{ ExRrightsExDividendDate: '1160105', SecuritiesCompanyCode: '5483', ExRrightsExDividend: '除息', CashDividend: '2.80000000', StockDividendRatio: '0.00000000' }]);
  assert.deepStrictEqual(x[0], { code: '5483', date: '2027-01-05', kind: '息', cash: 2.8, stockRatio: null });
});

test('財報：資產負債表、單季換算、年化 ROE 與負債比', () => {
  const feed = require('../sources/feed');
  const b = feed.parseBalance([{ 年度: '115', 季別: '3', 公司代號: '2330', 資產總計: '1000', 負債總計: '300', 歸屬於母公司業主之權益合計: '690', 權益總計: '700', 流動資產: '500', 流動負債: '200', 每股參考淨值: '269.85' }]);
  assert.equal(b.season, '2026Q3');
  assert.deepStrictEqual(b.stocks['2330'], { assets: 1000, liab: 300, equity: 690, curA: 500, curL: 200, nav: 269.85 });
  store.set('tw/fin/2026Q2', { season: '2026Q2', stocks: { 7777: { rev: 200, gross: 80, op: 40, net: 30, eps: 3 } } });
  store.set('tw/fin/2026Q3', { season: '2026Q3', stocks: { 7777: { rev: 330, gross: 140, op: 70, net: 54, eps: 5.4, bs: { assets: 1000, liab: 400, equity: 600, curA: 300, curL: 150, nav: 20 } } } });
  const h = feed.finHistory('7777');
  const q3 = h.at(-1);
  assert.equal(q3.quarterEps, 2.4);
  assert.equal(q3.qGrossMargin, 46.2); // (140-80)/(330-200)
  assert.equal(q3.roe, 12); // 54/600*100*4/3
  assert.equal(q3.debtRatio, 40);
  assert.equal(q3.currentRatio, 200);
  assert.equal(feed.finLatestAll()['7777'].roe, 12);
});

test('電子書：季報用當年度、年報用隔年（股東會年度）的清單，未到公布時間不給年報連結', () => {
  const { reportRows, ITEMS } = require('../public/stock.js');
  const qs = [{ y: 2025, q: 3, rev: 1 }, { y: 2025, q: 4, rev: 1 }, { y: 2026, q: 1, rev: 1 }, { y: 2026, q: 2 }];
  const r = reportRows(qs, '8415', '2026-12-27');
  assert.deepStrictEqual(r.map(x => x.y), [2026, 2025]);
  assert.deepStrictEqual(r[0].qs, [1]); // 沒有資料的季不列
  assert.match(r[0].quarterly, /co_id=8415&year=115&mtype=A$/);
  assert.equal(r[0].annual, null);
  assert.match(r[1].quarterly, /year=114&mtype=A$/);
  assert.match(r[1].annual, /year=115&mtype=F$/);
  assert.equal(reportRows(qs, '8415', '2026-03-31')[1].annual, null);
  assert.ok(ITEMS.some(x => x.id === 'e-report'));
});
