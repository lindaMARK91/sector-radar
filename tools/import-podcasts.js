#!/usr/bin/env node
'use strict';
// 匯入 Podcast 整理稿：接受參考站 /api/podcasts 匯出的 JSON（{episodes:[...]}）、單集 JSON 陣列或資料夾。
// 用法：node tools/import-podcasts.js podcasts.json [--images 圖檔資料夾]
// 檢查必要欄位（id、showId、title、date、sections），摘要圖檔複製到 podcasts/images/。
const fs = require('fs');
const path = require('path');
const SHOWS = ['gooaye', 'wilsonrice', 'yutinghao', 'statementdog'];

function validate(e) {
  const errs = [];
  for (const k of ['id', 'showId', 'title', 'date']) if (!e[k]) errs.push(`缺少 ${k}`);
  if (e.showId && !SHOWS.includes(e.showId)) errs.push(`未知節目 ${e.showId}`);
  if (!Array.isArray(e.sections) || !e.sections.length) errs.push('缺少 sections');
  if (e.date && !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) errs.push('日期格式需為 YYYY-MM-DD');
  return errs;
}

function load(src) {
  const st = fs.statSync(src);
  if (st.isDirectory()) return fs.readdirSync(src).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(src, f), 'utf8')));
  const j = JSON.parse(fs.readFileSync(src, 'utf8'));
  return Array.isArray(j) ? j : j.episodes || [j];
}

function run(src, imagesDir, dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data')) {
  const podDir = process.env.PODCAST_DIR || path.join(__dirname, '..', 'podcasts'); const epDir = path.join(podDir, 'episodes'), imgDir = path.join(podDir, 'images');
  fs.mkdirSync(epDir, { recursive: true }); fs.mkdirSync(imgDir, { recursive: true });
  const report = { ok: 0, failed: [] };
  for (const e of load(src)) {
    const errs = validate(e);
    if (errs.length) { report.failed.push({ id: e.id || '(無 id)', errs }); continue; }
    if (e.summaryImage?.src && imagesDir) {
      const name = path.basename(e.summaryImage.src);
      const from = path.join(imagesDir, name);
      if (fs.existsSync(from)) { fs.copyFileSync(from, path.join(imgDir, name)); }
    }
    if (e.summaryImage?.src && !e.summaryImage.src.startsWith('/podcast-images/')) e.summaryImage.src = '/podcast-images/' + path.basename(e.summaryImage.src);
    fs.writeFileSync(path.join(epDir, `${e.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`), JSON.stringify(e, null, 1));
    report.ok++;
  }
  return report;
}

if (require.main === module) {
  const src = process.argv[2];
  if (!src) { console.error('用法：node tools/import-podcasts.js <podcasts.json|資料夾> [--images 圖檔資料夾]'); process.exit(1); }
  const i = process.argv.indexOf('--images');
  const r = run(src, i > 0 ? process.argv[i + 1] : null);
  console.log(`匯入 ${r.ok} 集`); for (const f of r.failed) console.log('略過', f.id, f.errs.join('、'));
  process.exit(r.failed.length ? 2 : 0);
}
module.exports = { run, validate };
