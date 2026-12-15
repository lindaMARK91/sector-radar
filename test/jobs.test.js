'use strict';
require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const store = require('../lib/store');
const jobs = require('../lib/jobs');

// 2026-12-11 為週五；台灣時間 = UTC+8
const tw = hm => new Date(`2026-12-11T${hm}:00+08:00`);

test('盤後融資：21:00 前不執行，21:00 執行，未公布時 21:30 補查，成功後不再補查', () => {
  store.set('meta/slots', {});
  store.status('margin-totals', { lastErrorAt: null, nextAllowedAt: null });
  assert.equal(jobs.due('margin-totals', tw('20:59')), null);
  assert.equal(jobs.due('margin-totals', tw('21:00')), 'slot:21:00');
  assert.equal(jobs.due('margin-totals', tw('21:10')), null);
  assert.equal(jobs.due('margin-totals', tw('21:30')), 'retry:21:30'); // 前次失敗（未標記成功）
  jobs.markSlotSuccess('margin-totals', tw('21:31'));
  assert.equal(jobs.due('margin-totals', tw('22:00')), null); // 已成功，略過補查
});

test('排行 18:30 執行；週末不執行', () => {
  store.set('meta/slots', {});
  assert.equal(jobs.due('margin-ranking', tw('18:30')), 'slot:18:30');
  assert.equal(jobs.due('margin-ranking', new Date('2026-12-12T18:30:00+08:00')), null);
});

test('來源要求退避時，排程在退避期間不執行', () => {
  store.set('meta/slots', {});
  store.status('margin-totals', { nextAllowedAt: new Date(tw('21:00').getTime() + 30 * 60000).toISOString() });
  assert.equal(jobs.due('margin-totals', tw('21:00')), null);
  store.status('margin-totals', { nextAllowedAt: null });
});

test('執行紀錄：失敗會記錄錯誤並保留最後成功時間', async () => {
  const orig = jobs.JOBS['margin-totals'].run;
  jobs.JOBS['margin-totals'].run = async () => ({ ok: 1 });
  await jobs.runJob('margin-totals', 'test');
  const okAt = store.status('margin-totals').lastSuccess;
  jobs.JOBS['margin-totals'].run = async () => { const e = new Error('來源尚未公布'); e.retry = true; throw e; };
  const r = await jobs.runJob('margin-totals', 'test');
  jobs.JOBS['margin-totals'].run = orig;
  assert.equal(r.ok, false);
  const st = store.status('margin-totals');
  assert.equal(st.lastSuccess, okAt);
  assert.equal(st.lastError, '來源尚未公布');
  const log = store.get('meta/job-log');
  assert.equal(log[0].ok, false); assert.equal(log[1].ok, true);
});

test('盤中行情只在交易時段依頻率執行；快取遺失時先補抓一次', () => {
  store.status('tw-live', { lastSuccess: null, lastErrorAt: null });
  store.set('tw/live', null);
  assert.equal(jobs.due('tw-live', tw('08:00')), 'bootstrap');
  store.set('tw/live', { quotes: [] });
  assert.equal(jobs.due('tw-live', tw('08:00')), null);
  assert.equal(jobs.due('tw-live', tw('10:00')), 'interval');
  store.status('tw-live', { lastSuccess: tw('10:00').toISOString() });
  assert.equal(jobs.due('tw-live', tw('10:00')), null);
});
