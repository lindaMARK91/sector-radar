'use strict';
// 手動執行排程工作：node scripts/run-job.js tw-universe tw-history ...
const jobs = require('../lib/jobs');
(async () => {
  const names = process.argv.slice(2);
  if (!names.length) { console.log('可用工作：', Object.keys(jobs.JOBS).join(', ')); return; }
  for (const n of names) {
    const t = Date.now();
    const r = await jobs.runJob(n, 'cli');
    console.log(new Date().toISOString(), n, r.ok ? 'OK' : 'FAIL', `${((Date.now() - t) / 1000).toFixed(1)}s`, JSON.stringify(r.result || r.error).slice(0, 300));
  }
})();
