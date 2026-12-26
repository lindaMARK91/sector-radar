'use strict';
require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const C = require('../public/swing-core');
const S = require('../sources/swing');

const checks = (m, n, pending = 0) => Object.fromEntries(C.checksOf(m).map((c, i) => [c.id, { value: i < n ? true : i < n + pending ? null : false }]));
const bars = (closes, vol = () => 1000) => closes.map((c, i) => ({ d: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), c, h: c, v: vol(i) }));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≠ ${b}`);

test('評級邊界：8 分 A、7 分 B、6 分 B、5 分 C；待確認不給分', () => {
  for (const m of ['TW', 'JP', 'US']) assert.equal(C.checksOf(m).length, 10);
  assert.deepEqual([10, 8, 7, 6, 5, 0].map(n => C.score('TW', checks('TW', n)).grade), ['A', 'A', 'B', 'B', 'C', 'C']);
  assert.deepEqual(C.score('US', checks('US', 7, 2)), { score: 7, pending: 2, max: 9, grade: 'B' });
  assert.equal(C.score('JP', {}).pending, 10);
});

test('倉位：以風險金額算股數，捨去到交易單位', () => {
  const tw = C.position('TW', { funds: 1e6, riskPct: 1.5, entry: 100, stop: 93, target: 120 });
  assert.equal(tw.shares, 2142); near(tw.stopPct, 7); near(tw.rr, 20 / 7); assert.equal(tw.lowRr, false);
  assert.ok(tw.loss <= 15000);
  assert.equal(C.sharesText('TW', 2142), '2 張 142 股');
  assert.equal(C.position('JP', { funds: 3e6, riskPct: 1.5, entry: 2000, stop: 1850 }).shares, 300);
  assert.match(C.position('JP', { funds: 1e6, riskPct: 1, entry: 9000, stop: 8500 }).warnings[0], /單筆風險上限/);
  assert.match(C.position('JP', { funds: 1e5, riskPct: 100, entry: 9000, stop: 8500 }).warnings[0], /總資金不足/);
});
test('倉位：總資金上限、10% 停損與 2:1 邊界、錯誤價格', () => {
  const cap = C.position('US', { funds: 10000, riskPct: 5, entry: 100, stop: 99 });
  assert.equal(cap.shares, 100); assert.equal(cap.capped, true);
  assert.equal(C.position('US', { entry: 100, stop: 90, target: 120 }).warnings.length, 0);
  assert.equal(C.position('US', { entry: 100, stop: 90, target: 120 }).lowRr, false);
  assert.equal(C.position('US', { entry: 100, stop: 89.9, target: 120 }).warnings.length, 1);
  assert.equal(C.position('US', { entry: 100, stop: 90, target: 119 }).lowRr, true);
  assert.equal(C.position('US', { funds: 1e4, entry: 100, stop: 100 }).errors.length, 1);
  assert.equal(C.position('US', { funds: 1e4, entry: 100, stop: 95, target: 90 }).shares, undefined);
  assert.deepEqual(C.position('US', {}), { errors: [], warnings: [] });
});

test('特徵與大盤狀態：均線、季線方向、資料不足', () => {
  const up = S.features(bars(Array.from({ length: 80 }, (_, i) => 100 + i)));
  near(up.m20, 169.5); near(up.m60, 149.5); near(up.m60p, 139.5); near(up.r20, (179 / 159 - 1) * 100);
  assert.equal(C.trendOf(up), 'bull');
  assert.equal(C.trendOf(S.features(bars(Array.from({ length: 80 }, (_, i) => 200 - i)))), 'weak');
  assert.equal(C.trendOf(S.features(bars(Array.from({ length: 65 }, (_, i) => 100 + i)))), null); // 不足 70 日，不判斷季線方向
});
test('帶量突破與爆量下跌', () => {
  const flat = Array.from({ length: 80 }, (_, i) => (i === 79 ? 104 : 100));
  const x = S.features(bars(flat, i => (i === 79 ? 2000 : 1000)));
  assert.equal(x.bo, 100);
  assert.equal(S.features(bars(flat)).bo, undefined); // 沒有量就不算
  assert.ok(S.features(bars(flat.map((c, i) => (i === 79 ? 94 : c)), i => (i === 79 ? 2500 : 1000))).dump);
});
test('族群：前三分之一且至少 2 檔轉強', () => {
  const mk = (s, r20) => ({ s, r20, p: 110, m20: 100 });
  const sec = S.sectorsOf({ a: mk('甲', 20), b: mk('甲', 18), c: mk('乙', 30), d: mk('丙', 1), e: mk('丙', 2) }, { r20: 5 });
  assert.deepEqual([sec['乙'].rank, sec['乙'].strong, sec['甲'].rank, sec['甲'].strong], [1, 1, 2, 2]);
  const ev = s => C.evaluate('JP', { p: 1, s }, { index: [], sectors: sec }).sector.value;
  assert.equal(ev('乙'), false); // 排名第一但只有 1 檔
  assert.equal(ev('甲'), false); // 2 檔但排名第二
});

test('自動檢核：缺資料一律待確認，不猜', () => {
  for (const m of ['TW', 'JP', 'US']) assert.ok(Object.values(C.evaluate(m, null, { index: [], sectors: {} })).every(x => x.value === null));
  const e = C.evaluate('TW', { p: 10, t5: 500, ts: 2, mg: 3, yoy: 12, rm: '2026-11' }, { index: [], sectors: {} });
  assert.equal(e.twRevenue.value, true);
  assert.equal(e.twTrust.value, null); // 只知道買超，是否過熱要使用者確認
  assert.equal(e.twChips.value, null);
  assert.equal(e.earnings.value, null); // 只有營收、沒有財報
  assert.equal(C.evaluate('TW', { p: 10, mg: 25 }, { index: [] }).twChips.value, false);
});
test('財報日與信用倍率由使用者填入後判斷', () => {
  const us = d => C.evaluate('US', null, { index: [] }, { nextEarnings: d }, '2026-12-25').usEarningsDate.value; // 週五
  assert.equal(us('2027-01-01'), false); assert.equal(us('2027-01-04'), true); assert.equal(us('2026-12-01'), null);
  const jp = r => C.evaluate('JP', null, { index: [] }, { marginRatio: r }, '2026-12-25').jpMargin.value;
  assert.deepEqual([jp(4.99), jp(5), jp(null)], [true, false, null]);
});
test('重新帶入時保留自己改過的項目', () => {
  const m = C.mergeChecks('TW', { trend: { value: false, by: 'user' }, sector: { value: false, by: 'auto' } }, { trend: { value: true, evidence: 'x' }, sector: { value: true, evidence: 'y' } });
  assert.deepEqual([m.trend.value, m.trend.by, m.sector.value], [false, 'user', true]);
});

test('Prompt：標示待確認、只列出現的市場、不含資金股數與狀態', () => {
  const it = C.cleanItem({ market: 'US', code: 'net', name: 'Cloudflare', price: 100, status: 'holding', checks: checks('US', 6, 2), plan: { entry: 100, stop: 95, target: 115, funds: 987654 }, note: '測試' });
  const p = C.buildPrompt([it], { date: '2026-12-26', trends: { US: 'weak' } });
  assert.match(p, /\[待確認\]/); assert.match(p, /嚴禁編造/); assert.match(p, /R:R 3\.00/); assert.match(p, /轉弱/);
  assert.doesNotMatch(p, /987654|已持有|投信|日圓/);
});
test('匯入：驗證版本、略過壞資料、重算分數、合併留較新的', () => {
  assert.throws(() => C.parseImport('x'), /JSON/);
  assert.throws(() => C.parseImport('{"items":[]}'), /匯出的檔案/);
  const item = { id: 'TW-2330-a', market: 'TW', code: '2330', checks: checks('TW', 8), score: 1, grade: 'C', updatedAt: '2026-12-26T00:00:00Z' };
  const r = C.parseImport(JSON.stringify({ version: 1, items: [item, { market: 'XX', code: '1' }, { market: 'constructor', code: '1' }, { market: 'TW', code: '<img>' }, null] }));
  assert.equal(r.items.length, 1); assert.equal(r.skipped, 4); assert.equal(r.items[0].grade, 'A'); assert.equal(r.funds, null);
  const old = { ...r.items[0], id: 'other', updatedAt: '2026-12-01T00:00:00.000Z' };
  assert.deepEqual(C.mergeItems([old], r.items).map(x => x.id), ['TW-2330-a']);
  assert.equal(C.mergeItems([{ ...old, status: 'closed' }], r.items).length, 2);
});

const up = (over = {}) => ({ n: 'x', s: '甲', p: 110, d: '2026-12-24', m10: 109, m20: 105, m60: 100, m60p: 98, r20: 10, r60: 20, vr5: 0.8, tv: 1e9, ...over });
const world = stocks => ({ index: [{ id: 'twii', name: '加權', r20: 1, r60: 2 }], sectors: { 甲: { rank: 1, of: 3, r20: 10, strong: 3 } }, stocks });
test('系統篩選：門檻、排序、同族群上限，待確認不計分', () => {
  const d = world({ 1001: up(), 1002: up({ tv: 1e6 }), 1003: up({ dump: '2026-12-23' }), 1004: up({ rs: '處置中' }), 1005: up({ r60: 1 }), 1006: up({ p: 99 }), 1007: up({ s: '乙', yoy: 20, rm: '2026-11' }), 1008: { n: '缺資料', s: '甲', p: 10, tv: 1e9 } });
  const q = C.screen('TW', d);
  assert.deepEqual(q.rows.map(r => r.code).sort(), ['1001', '1007']); assert.equal(q.total, 8);
  for (const r of q.rows) { assert.equal(r.score, Object.values(r.checks).filter(c => c.value === true).length); assert.equal(r.checks.catalyst.value, null); }
  const many = world(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [2000 + i, up({ r60: 20 + i, s: i < 20 ? '甲' : `族${i}` })])));
  const m = C.screen('TW', many);
  assert.equal(m.passed, 30); assert.equal(m.rows.filter(r => r.x.s === '甲').length, 5); assert.equal(m.rows.length, 15); assert.equal(m.rows[0].code, '2019');
});
test('日美財報：對齊去年同季、虧損與轉盈、日股未成長時保留上修待確認', () => {
  const t = (k, o) => ({ meta: { type: [k] }, [k]: Object.entries(o).map(([asOfDate, raw]) => ({ asOfDate, reportedValue: { raw } })) });
  const F = S.parseFin({ timeseries: { result: [t('quarterlyNetIncome', { '2025-09-28': 10, '2026-06-28': 5, '2026-09-27': 15 }), t('quarterlyOperatingRevenue', { '2026-09-27': 100 }), { meta: { type: ['quarterlyGrossProfit'] } }] } });
  assert.deepEqual([F.d, F.ni, F.rev, F.gp], ['2026-09-27', [15, 10], null, null]);
  assert.equal(S.parseFin({ timeseries: { result: [t('quarterlyNetIncome', { '2026-06-28': 5, '2026-09-27': 15 })] } }), null);
  const ev = (m, ni) => C.evaluate(m, { p: 1, fin: { d: '2026-09-30', ni } }, { index: [] });
  assert.equal(ev('US', [15, 10]).earnings.value, true); assert.equal(ev('US', [-5, -10]).earnings.value, false);
  assert.match(ev('US', [5, -1]).earnings.evidence, /轉盈/);
  const jp = ev('JP', [5, 10]); assert.deepEqual([jp.earnings.value, jp.jpEarnings.value], [false, null]);
  assert.deepEqual([S.usSector('Technology', 'Semiconductors'), S.usSector('Healthcare', 'Biotechnology'), S.usSector('', '')], ['半導體', '生技製藥', null]);
});
