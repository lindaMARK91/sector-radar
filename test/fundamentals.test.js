'use strict';
require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const f = require('../sources/fundamentals');
const fx = n => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');

test('集保：千張大戶比例與股東人數', () => {
  const x = f.parseTdcc(fx('tdcc.csv'));
  assert.equal(x.date, '2026-12-11');
  assert.ok(x.stocks['2330'].bigPct > 50);
  assert.ok(x.stocks['2330'].holders > 100000);
  assert.ok(!x.stocks['000218'], '非普通股排除');
});

test('月營收：公開資訊觀測站表格（含大寫 <Td>）', () => {
  const r = f.parseRevenueMops(fx('mops_rev.html'));
  assert.equal(r['1101'].rev, 16357176);
  assert.equal(r['1101'].yoy, 17.82);
  assert.equal(r['1101'].cumYoy, 4.93);
});

test('月營收：OpenAPI 民國年月與欄位', () => {
  const x = f.parseRevenueOpenapi([{ '資料年月': '11511', '公司代號': '1101', '營業收入-當月營收': '100', '營業收入-去年當月營收': '80', '營業收入-上月營收': '90', '營業收入-去年同月增減(%)': '25', '營業收入-上月比較增減(%)': '11.1', '累計營業收入-前期比較增減(%)': '5', '備註': '-' }]);
  assert.equal(x.month, '2026-11');
  assert.equal(x.stocks['1101'].yoy, 25);
  assert.equal(f.prevMonth('2026-01'), '2025-12');
});

test('月營收：創新高與連續月數', () => {
  const store = require('../lib/store');
  for (let i = 0; i < 16; i++) {
    const y = 2025 + Math.floor(i / 12), m = String((i % 12) + 1).padStart(2, '0');
    store.set(`tw/revenue/${y}-${m}`, { month: `${y}-${m}`, tse: { 9999: { rev: i < 13 ? 100 + i : 200 + i, yoy: 10 } }, otc: {} });
  }
  const s = f.revenueStats().stocks['9999'];
  assert.equal(s.newHigh, true);
  assert.ok(s.highStreak >= 3);
  assert.equal(s.yoyStreak, 16);
});

test('動態：重大訊息與財報欄位（中英文欄名都能讀）', () => {
  const feed = require('../sources/feed');
  const a = feed.parseAnnouncements([{ '發言日期': '1151213', '發言時間': '70003', SecuritiesCompanyCode: '3489', CompanyName: '長耀地產', '主旨': '公告\r\n更名', '說明': '1.說明' }], 'otc');
  assert.equal(a[0].date, '2026-12-13');
  assert.equal(a[0].time, '07:00');
  assert.equal(a[0].title, '公告 更名');
  const f = feed.parseFinancials([{ Year: '115', Season: '3', SecuritiesCompanyCode: '1240', '營業收入': '100', '營業毛利（毛損）淨額': '30', '營業利益（損失）': '10', '本期淨利（淨損）': '8', '基本每股盈餘（元）': '1.23' }]);
  assert.equal(f.season, '2026Q3');
  assert.equal(f.stocks['1240'].eps, 1.23);
});
