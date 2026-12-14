'use strict';
// 個股查詢頁（public/stock.js）的資料整理：現金流量換單季、近四季、週轉率、F 分數、河流圖
const test = require('node:test');
const assert = require('node:assert');
global.DASH = '—';
global.fmt = (n, d = 2) => (n == null || !Number.isFinite(n) ? DASH : n.toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d }));
global.sgn = (n, d = 2, unit = '%') => (n == null || !Number.isFinite(n) ? DASH : (n > 0 ? '+' : '') + fmt(n, d) + unit);
global.cls = n => (n == null ? 'flat' : n > 0 ? 'up' : n < 0 ? 'down' : 'flat');
global.esc = s => String(s ?? '');
const { StockData, ITEMS, GROUPS } = require('../public/stock.js');

const QE = ['03-31', '06-30', '09-30', '12-31'];
// 造 3 年（12 季）的資料：營收每季 100、成長 10%/年；現金流以年初累計數提供
function sample() {
  const fin = [], bs = [], cf = [];
  for (let y = 2023; y <= 2025; y++) {
    let ytdCfo = 0, ytdCapex = 0, ytdInt = 0;
    for (let q = 1; q <= 4; q++) {
      const date = `${y}-${QE[q - 1]}`, g = 1 + 0.1 * (y - 2023);
      const rev = 100 * g, cogs = 60 * g, gross = rev - cogs, op = 20 * g, pre = 22 * g, net = 18 * g;
      for (const [type, value] of Object.entries({ Revenue: rev, CostOfGoodsSold: cogs, GrossProfit: gross, OperatingExpenses: gross - op, OperatingIncome: op, TotalNonoperatingIncomeAndExpense: pre - op, PreTaxIncome: pre, IncomeAfterTaxes: net, EquityAttributableToOwnersOfParent: net, EPS: net / 10 })) fin.push({ date, type, value });
      for (const [type, value] of Object.entries({ TotalAssets: 1000, CurrentAssets: 500, CashAndCashEquivalents: 200, AccountsReceivableNet: 100, Inventories: 150, Prepayments: 10, PropertyPlantAndEquipment: 300, NoncurrentAssets: 500, CurrentLiabilities: 250, AccountsPayable: 80, ShorttermBorrowings: 50, NoncurrentLiabilities: 150, BondsPayable: 100, Liabilities: 400, OrdinaryShare: 100, CapitalSurplus: 50, RetainedEarnings: 400, EquityAttributableToOwnersOfParent: 600, Equity: 600, 'TotalAssets_per': 100 })) bs.push({ date, type, value });
      ytdCfo += 25 * g; ytdCapex -= 5; ytdInt += 1;
      for (const [type, value] of Object.entries({ CashFlowsFromOperatingActivities: ytdCfo, PropertyAndPlantAndEquipment: ytdCapex, InterestExpense: ytdInt, CashProvidedByInvestingActivities: ytdCapex, CashFlowsProvidedFromFinancingActivities: 0 })) cf.push({ date, type, value });
    }
  }
  const price = []; const d = new Date('2023-01-02T00:00:00Z');
  while (d < new Date('2026-06-01T00:00:00Z')) { if (d.getUTCDay() % 6) price.push({ date: d.toISOString().slice(0, 10), close: 50 + (d.getUTCMonth() % 6) }); d.setUTCDate(d.getUTCDate() + 1); }
  const rev = []; for (let y = 2022; y <= 2025; y++) for (let m = 1; m <= 12; m++) rev.push({ revenue_year: y, revenue_month: m, revenue: 30 + (y - 2022) * 3 });
  const div = [{ year: '112年', CashEarningsDistribution: 4, CashExDividendTradingDate: '2024-07-01' }, { year: '113年', CashEarningsDistribution: 5, CashExDividendTradingDate: '2025-07-01' }];
  return StockData.build({ fin, bs, cf, rev, price, div, own: null });
}

test('現金流量表年初累計數換成單季', () => {
  const d = sample();
  const q2 = d.quarters.find(x => x.y === 2024 && x.q === 2), q1 = d.quarters.find(x => x.y === 2024 && x.q === 1);
  assert.ok(Math.abs(q1.cfo - 27.5) < 1e-9); assert.ok(Math.abs(q2.cfo - 27.5) < 1e-9);
  assert.strictEqual(q2.capex, -5); assert.ok(Math.abs(q2.fcf - 22.5) < 1e-9); assert.strictEqual(q2.intExp, 1);
});

test('近四季合計、ROE、杜邦拆解一致', () => {
  const d = sample(), x = d.quarters.at(-1);
  assert.ok(Math.abs(x.rev4 - 480) < 1e-9);
  assert.ok(Math.abs(x.net4 - 86.4) < 1e-9);
  assert.ok(Math.abs(x.roe4 - 86.4 / 600 * 100) < 1e-9);
  assert.ok(Math.abs(x.dpRoe - x.netAll4 / 600 * 100) < 1e-9, '杜邦三項相乘等於 ROE');
});

test('週轉率、天數、流速動比、利息保障倍數', () => {
  const x = sample().quarters.at(-1);
  assert.ok(Math.abs(x.arT - 120 * 4 / 100) < 1e-9);
  assert.ok(Math.abs(x.invT - 72 * 4 / 150) < 1e-9);
  assert.ok(Math.abs(x.dso - 365 / 4.8) < 1e-9);
  assert.ok(Math.abs(x.ccc - (x.dso + x.dio - x.dpo)) < 1e-9);
  assert.strictEqual(x.curR, 200); assert.ok(Math.abs(x.quickR - (500 - 150 - 10) / 250 * 100) < 1e-9);
  assert.ok(Math.abs(x.intCov - (x.pretax4 + 4) / 4) < 1e-9);
  assert.strictEqual(x.borrowR, 15);
});

test('成長率與 F 分數', () => {
  const x = sample().quarters.at(-1);
  assert.ok(Math.abs(x.revYoy - (1.2 / 1.1 - 1) * 100) < 1e-9);
  assert.ok(x.fN >= 7 && x.fScore >= 0 && x.fScore <= 9);
  assert.strictEqual(x.fTests.length, 9);
});

test('月營收長短期平均與年增', () => {
  const m = sample().months.at(-1);
  assert.strictEqual(m.m3, 39); assert.strictEqual(m.m12, 39);
  assert.ok(Math.abs(m.m3Yoy - (39 / 36 - 1) * 100) < 1e-9);
});

test('河流圖：倍數線涵蓋分布、模型不適用的期間留空', () => {
  const d = sample();
  const pe = d.rivers.pe; assert.ok(pe.ok);
  const pes = pe.points.filter(p => p.bands).map(p => p.close / p.base);
  assert.ok(pe.points.some(p => !p.bands), '財報公布前沒有近四季 EPS 的週要留空');
  const lines = pe.labels.map(l => parseFloat(l));
  assert.ok(lines[0] <= Math.min(...pes) + 1e-9 || lines[0] <= pe.min * 1.5);
  assert.ok(lines.at(-1) >= Math.max(...pes) * 0.9);
  const ddm = d.rivers.ddm; assert.ok(ddm.ok);
  const p = ddm.points.filter(q => q.bands).at(-1);
  assert.ok(Math.abs(p.bands[2] - p.base * 1.02 / 0.08) < 1e-9, '折現率 10% 的價格 = 股利 × 1.02 ÷ 8%');
});

test('選單涵蓋財報狗八大類，項目代號不重複', () => {
  assert.strictEqual(GROUPS.length, 8);
  const ids = ITEMS.map(x => x.id); assert.strictEqual(new Set(ids).size, ids.length);
  for (const [g] of GROUPS) assert.ok(ITEMS.some(x => x.g === g), g);
});
