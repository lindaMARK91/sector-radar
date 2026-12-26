'use strict';
// 由 fetch.js 的快取產生 seed/tw-fin.json：網站開始收錄（2026Q3）之前的各季累計損益，選股要跟去年同季比。單位千元，順序 [營收, 毛利, 營業利益, 母公司淨利, EPS]
// 用法：node tools/backtest/seed.js <快取目錄>
const fs = require('fs');
const path = require('path');
const seasons = {};
for (const s of ['2025Q1', '2025Q2', '2025Q3', '2025Q4', '2026Q1', '2026Q2']) {
  seasons[s] = {};
  for (const mk of ['sii', 'otc']) for (const [c, v] of Object.entries(JSON.parse(fs.readFileSync(path.join(process.argv[2], `fin/${s}-${mk}.json`))))) seasons[s][c] = [v.rev, v.gross, v.op, v.net, v.eps];
  if (Object.keys(seasons[s]).length < 1700) throw new Error(`${s} 只有 ${Object.keys(seasons[s]).length} 家`);
}
const out = path.join(__dirname, '..', '..', 'seed', 'tw-fin.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ source: '公開資訊觀測站 t163sb04 綜合損益表彙總', unit: '千元；年初累計', seasons }));
console.log(Object.fromEntries(Object.entries(seasons).map(([k, v]) => [k, Object.keys(v).length])), fs.statSync(out).size);
