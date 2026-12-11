#!/usr/bin/env node
'use strict';
// 由單集 JSON 的「五分鐘摘要」五點產生摘要圖（SVG，1320×880），不呼叫 AI。
// 用法：node tools/make-summary-card.js podcasts/episodes/gooaye-720.json
// 輸出到 podcasts/images/<id>.svg，並把單集 summaryImage 指向它（已有圖檔者不覆蓋，除非 --force）
const fs = require('fs');
const path = require('path');
const COLORS = { gooaye: '#c2410c', wilsonrice: '#2563eb', yutinghao: '#7c3aed', statementdog: '#0f766e' };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function wrap(text, max) { const out = []; let line = ''; for (const ch of text) { line += ch; if (line.length >= max) { out.push(line); line = ''; } } if (line) out.push(line); return out; }

function card(ep) {
  const color = COLORS[ep.showId] || '#203044';
  const pts = (ep.sections || []).find(s => s.id === 'summary')?.items?.slice(0, 5) || [];
  let y = 210;
  const blocks = pts.map((p, i) => {
    const title = wrap(p.title, 30).slice(0, 2);
    const body = wrap(p.text, 44).slice(0, 2);
    const g = `<g transform="translate(70,${y})"><circle cx="18" cy="16" r="18" fill="${color}"/><text x="18" y="23" font-size="20" fill="#fff" text-anchor="middle" font-weight="700">${i + 1}</text>
      ${title.map((t, k) => `<text x="52" y="${24 + k * 30}" font-size="26" font-weight="700" fill="#203044">${esc(t)}</text>`).join('')}
      ${body.map((t, k) => `<text x="52" y="${24 + title.length * 30 + 8 + k * 26}" font-size="19" fill="#4b5b6e">${esc(t)}${k === 1 && p.text.length > 88 ? '…' : ''}</text>`).join('')}
      ${p.time ? `<text x="1180" y="24" font-size="18" fill="#6b7a8c" text-anchor="end" font-family="monospace">${esc(p.time)}</text>` : ''}</g>`;
    y += 30 * title.length + 26 * body.length + 44;
    return g;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1320" height="880" viewBox="0 0 1320 880" font-family="'Noto Sans TC','Microsoft JhengHei',sans-serif">
  <rect width="1320" height="880" fill="#f6f8fa"/><rect x="0" y="0" width="1320" height="14" fill="${color}"/>
  <text x="70" y="90" font-size="24" fill="${color}" font-weight="700">${esc(ep.showName)} · ${esc(ep.episodeLabel)} · ${esc(ep.date)}</text>
  <text x="70" y="150" font-size="40" font-weight="800" fill="#14243a">${esc(wrap(ep.title, 30)[0])}</text>
  ${blocks}
  <text x="70" y="850" font-size="16" fill="#8a97a6">五分鐘摘要 · 主持人觀點整理 · 不構成投資建議</text></svg>`;
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error('用法：node tools/make-summary-card.js <episode.json> [--force]'); process.exit(1); }
  const ep = JSON.parse(fs.readFileSync(file, 'utf8'));
  const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  const imgDir = path.join(process.env.PODCAST_DIR || path.join(__dirname, '..', 'podcasts'), 'images');
  fs.mkdirSync(imgDir, { recursive: true });
  const existing = ep.summaryImage?.src && fs.existsSync(path.join(imgDir, path.basename(ep.summaryImage.src)));
  if (existing && !process.argv.includes('--force')) { console.log('已有摘要圖，略過（加 --force 覆蓋）'); process.exit(0); }
  const out = path.join(imgDir, `${ep.id}.svg`);
  fs.writeFileSync(out, card(ep));
  ep.summaryImage = { src: `/podcast-images/${ep.id}.svg`, width: 1320, height: 880, alt: `${ep.showName} ${ep.episodeLabel} 摘要圖。${(ep.sections || []).find(s => s.id === 'summary')?.items?.map(i => i.title).join('；') || ''}` };
  fs.writeFileSync(file, JSON.stringify(ep, null, 1));
  console.log('已產生', out);
}
module.exports = { card };
