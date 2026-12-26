'use strict';
require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const G = require('../lib/growth-score');
const growth = require('../sources/growth');

const cum = (y, k = 1) => ({ [`${y}Q1`]: { rev: 100 * k, gross: 30 * k, op: 10 * k, net: 8 * k, eps: 1 * k }, [`${y}Q2`]: { rev: 200 * k, gross: 62 * k, op: 21 * k, net: 17 * k, eps: 2 * k }, [`${y}Q3`]: { rev: 300 * k, gross: 96 * k, op: 33 * k, net: 27 * k, eps: 3 * k }, [`${y}Q4`]: { rev: 400 * k, gross: 130 * k, op: 45 * k, net: 36 * k, eps: 4 * k } });
const months = (start, yoys) => yoys.map((y, i) => ({ month: `2026-${String(start + i).padStart(2, '0')}`, lastYear: 100, rev: 100 + y, yoy: y }));

test('財報：年初累計換單季，和去年同季比，近四季 EPS 跨年加總', () => {
  const c = { ...cum(2025), ...cum(2026, 1.5) }; delete c['2026Q4'];
  const f = G.finFeatures(c);
  assert.equal(f.season, '2026Q3');
  assert.ok(Math.abs(f.opGrowth - 50) < 1e-9); // 12 → 18
  assert.ok(Math.abs(f.ttmEps - (1 + 4.5)) < 1e-9); // 2025Q4 單季 1 ＋ 2026 前三季 4.5
  assert.ok(Math.abs(f.gmChange) < 1e-9);
  delete c['2025Q2'];
  assert.equal(G.finFeatures(c), null); // 缺去年同季就不給分
});

test('財報：去年同季虧損時成長方向正確，不會算出負成長', () => {
  const c = { ...cum(2025), ...cum(2026) }; delete c['2026Q4'];
  c['2025Q3'] = { ...c['2025Q3'], op: 21 - 5 }; // 去年 Q3 單季營業虧損 5
  assert.ok(G.finFeatures(c).opGrowth > 0);
});

test('月營收：近 3 個月年增、加速度、連兩個月轉負', () => {
  const a = G.revFeatures(months(6, [10, 10, 10, 20, 30, 40]));
  assert.ok(Math.abs(a.yoy3 - 30) < 1e-9 && Math.abs(a.accel - 20) < 1e-9 && a.positive3 && !a.negative2);
  assert.ok(G.revFeatures(months(6, [10, 10, 10, 20, -1, -2])).negative2);
  assert.equal(G.revFeatures(months(6, [1, 2, 3])), null);
});

test('股價：連續收在季線下的天數', () => {
  const up = Array.from({ length: 100 }, (_, i) => 100 + i);
  assert.equal(G.priceFeatures(up, up).below, 0);
  assert.equal(G.priceFeatures([...up, 100, 100], up).below, 2);
  assert.equal(G.priceFeatures(up.slice(0, 79), up), null);
});

const stock = (i, over = {}) => ({ code: String(1000 + i), sector: '產業' + (i % 10), px: { ret20: i, ret60: i, dist: 5, rising: true, below: 0, turnover: 1e8 }, rev: { yoy3: i, accel: i, positive3: true, negative2: false }, fin: { ttmOp: 1, qOp: 1, opGrowth: i, netGrowth: i, gmChange: i }, pe: 20, pePct: 50, instAll: i, instTrust: i, restricted: null, marginRatio: null, ...over });

test('計分：排序正確，淘汰條件各自計數', () => {
  const all = Array.from({ length: 60 }, (_, i) => stock(i));
  all.push(stock(61, { restricted: '處置中' }), stock(62, { pe: 90 }), stock(63, { marginRatio: 120 }), stock(64, { sector: '金融保險' }), stock(65, { px: { ...stock(1).px, turnover: 1e6 } }));
  const r = G.rank(all);
  assert.equal(r.rows.length, 60); assert.equal(r.rows[0].code, '1059'); assert.equal(r.rows.at(-1).code, '1000');
  assert.deepEqual([r.rejected.restricted, r.rejected.hotPe, r.rejected.margin, r.rejected.sector, r.rejected.turnover], [1, 1, 1, 1, 1]);
  assert.ok(r.rows.every(x => x.score >= 0 && x.score <= 100));
});

test('名單進出：最多 20 檔、同產業最多 5 檔、大盤偏弱不加新股、80 名外剔除', () => {
  const all = Array.from({ length: 100 }, (_, i) => stock(i, i >= 90 ? { sector: '同產業' } : {}));
  const { rows } = G.rank(all), a = G.rebalance([], rows, all);
  assert.equal(a.members.length, 20);
  assert.equal(a.members.filter(c => Number(c) >= 1090).length, 5);
  assert.equal(G.rebalance([], rows, all, { marketOk: false }).members.length, 0);
  const b = G.rebalance([rows[29].code, rows[85].code], rows, all, { marketOk: false });
  assert.deepEqual(b.members, [rows[29].code]); assert.equal(b.removed[0].why, 'rank');
  const weak = all.map(s => (s.code === rows[0].code ? { ...s, px: { ...s.px, below: 10 } } : s));
  const c = G.rebalance([rows[0].code], rows, weak);
  assert.equal(c.removed[0].why, 'ma'); assert.ok(!c.added.includes(rows[0].code)); // 剛剔除的當天不會又加回
  const hot = all.map(s => (s.code === rows[0].code ? { ...s, pe: 90, px: { ...s.px, dist: 60 } } : s)), h = G.rank(hot);
  assert.deepEqual(G.rebalance([rows[0].code], h.rows, hot, { marketOk: false }).removed, []); // 漲多不剔除
  const loss = all.map(s => (s.code === rows[0].code ? { ...s, fin: { ...s.fin, qOp: -1 } } : s));
  assert.equal(G.rebalance([rows[0].code], G.rank(loss).rows, loss).removed[0].why, 'broken');
});

test('還原股價：除息不算跌、減資跳動不算漲', () => {
  const d = ['a', 'b', 'c', 'd'];
  const x = growth.continuous([100, 95, 95, 190], d, [{ date: 'b', cash: 5, stockRatio: null }]);
  x.forEach(v => assert.ok(Math.abs(v - 190) < 1e-9));
});

test('處置與變更交易名單：過期的不算', () => {
  const r = growth.parseRestricted({ punish: [{ Code: '2330', DispositionPeriod: '115/12/21～115/12/28' }, { Code: '1101', DispositionPeriod: '115/11/01～115/11/10' }, { Code: '059664', DispositionPeriod: '115/12/21～115/12/28' }], altered: [{ Code: '1213' }], disposal: [{ SecuritiesCompanyCode: '3259', DispositionPeriod: '1151224~1151231' }], cmode: [{ SecuritiesCompanyCode: '2067', AlteredTrading: 'Ｙ' }] }, '2026-12-24');
  assert.deepEqual(Object.keys(r).sort(), ['1213', '2067', '2330', '3259']);
});

test('公開資訊觀測站綜合損益彙總：依表頭取值', () => {
  const html = "<table class='hasBorder'><tr><th>公司<br>代號</th><th>公司名稱</th><th>營業收入</th><th>營業毛利（毛損）</th><th>營業毛利（毛損）淨額</th><th>營業利益（損失）</th><th>淨利（淨損）歸屬於母公司業主</th><th>基本每股盈餘（元）</th></tr><tr class='even'><td>1101</td><td>台泥</td><td>1,000</td><td>300</td><td>290</td><td>-5</td><td>--</td><td>0.93</td></tr></table>";
  assert.deepEqual(growth.parseIncomeMops(html), { 1101: { rev: 1000, gross: 290, op: -5, net: null, eps: 0.93 } });
});
