'use strict';
// GitHub Actions 用：匯入 imports/ 的 CSV、執行到期的排程工作，結果寫入執行紀錄。
// 環境變數：DATA_DIR（資料分支工作目錄）、FORCE_JOB（手動指定工作，逗號分隔）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('../lib/store');
const jobs = require('../lib/jobs');
const margin = require('../sources/margin');
const ii = require('../sources/indexImpact');

const IMPORTS = path.join(__dirname, '..', 'imports');
const HANDLERS = {
  'margin-ranking.csv': t => margin.importRankingCsv(t),
  'wantgoo-tse-exetf.csv': t => margin.importSeriesCsv('wantgoo-tse-exetf', t),
  'wantgoo-otc-exetf.csv': t => margin.importSeriesCsv('wantgoo-otc-exetf', t),
  'qqq-holdings.csv': t => { try { return { ok: true, ...ii.importNdxCsv(t) }; } catch (e) { return { ok: false, errors: [e.message] }; } },
};

function processImports() {
  if (!fs.existsSync(IMPORTS)) return;
  const seen = store.get('meta/imports', {});
  for (const [name, fn] of Object.entries(HANDLERS)) {
    const f = path.join(IMPORTS, name);
    if (!fs.existsSync(f)) continue;
    const text = fs.readFileSync(f, 'utf8');
    const hash = crypto.createHash('sha256').update(text).digest('hex');
    if (seen[name] === hash) continue; // 同一份檔案只匯入一次
    const r = fn(text);
    seen[name] = hash;
    store.logRun({ job: `import:${name}`, trigger: 'imports/', ok: !!r.ok, result: r.ok ? { count: r.count ?? r.rows?.length } : undefined, error: r.ok ? undefined : (r.errors || []).slice(0, 5).join('；') });
    console.log('匯入', name, r.ok ? '成功' : '失敗', r.ok ? '' : r.errors);
  }
  store.set('meta/imports', seen);
}

(async () => {
  const gi = path.join(require('../lib/config').dataDir, '.gitignore');
  // 盤中報價與可重抓的大檔放 Actions 快取，不寫入資料分支；永豐即時快照只給 Telegram 摘要用，不可公開
  fs.mkdirSync(path.dirname(gi), { recursive: true });
  fs.writeFileSync(gi, ['tw/live.json', 'tw/sj-live.json', 'jp/live.json', 'us/live.json', 'index/us-quotes.json', 'jp/history.json', 'tw/announcements-*.json', '*.tmp', ''].join('\n'));
  processImports();
  const forced = (process.env.FORCE_JOB || '').split(',').map(s => s.trim()).filter(Boolean).filter(n => n !== 'telegram-test'); // telegram-test 由 telegram-digest.js 處理
  const names = forced.length ? forced : Object.keys(jobs.JOBS).filter(n => jobs.due(n));
  console.log('本次執行：', names.join(', ') || '（無到期工作）');
  for (const n of names) {
    const t = Date.now();
    const r = await jobs.runJob(n, forced.length ? 'actions:manual' : 'actions:schedule');
    if (r.ok) jobs.markSlotSuccess(n);
    console.log(n, r.ok ? 'OK' : 'FAIL', `${((Date.now() - t) / 1000).toFixed(1)}s`, JSON.stringify(r.result || r.error).slice(0, 200));
  }
  // 台股個股公告（個股資訊用），每次更新
  try { await require('../sources/insight').insight({ market: 'TW', code: '2330', row: { market: 'tse' } }); await require('../sources/insight').insight({ market: 'TW', code: '6488', row: { market: 'otc' } }); } catch { /* 非必要 */ }
})();
