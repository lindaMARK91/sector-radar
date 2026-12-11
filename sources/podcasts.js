'use strict';
// Podcast 資料庫：讀取 data/podcasts/episodes/*.json（與參考站相同的單集格式），程式化全文搜尋，不呼叫 AI。
const fs = require('fs');
const path = require('path');
const config = require('../lib/config');

const SHOWS = [
  { id: 'gooaye', name: '股癌', host: '謝孟恭', color: '#c2410c' },
  { id: 'wilsonrice', name: '股海飯桶', host: '飯桶（Wilson）', color: '#2563eb' },
  { id: 'yutinghao', name: '財經皓角', host: '游庭皓', color: '#7c3aed' },
  { id: 'statementdog', name: '財報狗', host: '威宇、Sky', color: '#0f766e' },
];

// 常見公司別名（中英文、代號）
const ALIASES = [
  ['台積電', '台積', 'TSMC', '2330', 'TSM'], ['輝達', 'NVIDIA', 'NVDA', '英偉達', '黃仁勳'], ['鴻海', 'Foxconn', '2317', '鴻海精密'], ['聯發科', 'MediaTek', '2454', '發哥'],
  ['蘋果', 'Apple', 'AAPL'], ['微軟', 'Microsoft', 'MSFT'], ['特斯拉', 'Tesla', 'TSLA'], ['谷歌', 'Google', 'Alphabet', 'GOOGL', 'GOOG'], ['亞馬遜', 'Amazon', 'AMZN', 'AWS'],
  ['超微', 'AMD'], ['博通', 'Broadcom', 'AVGO'], ['美光', 'Micron', 'MU'], ['三星', 'Samsung'], ['英特爾', 'Intel', 'INTC'], ['Meta', '臉書', 'Facebook', 'META'],
  ['甲骨文', 'Oracle', 'ORCL'], ['Palantir', 'PLTR', '帕蘭提爾'], ['Anthropic', 'ANT', 'Claude'], ['OpenAI', 'ChatGPT'], ['廣達', 'Quanta', '2382'], ['緯創', 'Wistron', '3231'],
  ['日月光', 'ASE', '3711', '日月光投控'], ['台達電', 'Delta', '2308'], ['聯電', 'UMC', '2303'], ['華碩', 'ASUS', '2357'], ['技嘉', 'Gigabyte', '2376'], ['緯穎', 'Wiwynn', '6669'],
  ['Palo Alto Networks', 'PANW', 'Palo Alto'], ['CrowdStrike', 'CRWD'], ['軟銀', 'SoftBank', '9984'], ['艾司摩爾', 'ASML'], ['波克夏', 'Berkshire', 'BRK'], ['元大台灣50', '0050'], ['S&P 500 ETF', 'VOO', 'SPY'], ['那斯達克 100 ETF', 'QQQ'],
];

const fold = s => String(s || '').normalize('NFKC').toLowerCase();

let cache = { mtime: 0, episodes: [] };
function dir() { return path.join(config.podcastDir || path.join(config.dataDir, 'podcasts'), 'episodes'); }

function load() {
  const d = dir();
  let files = [];
  try { files = fs.readdirSync(d).filter(f => f.endsWith('.json')); } catch { return []; }
  const mtime = files.reduce((m, f) => Math.max(m, fs.statSync(path.join(d, f)).mtimeMs), 0) + files.length;
  if (mtime === cache.mtime) return cache.episodes;
  const episodes = files.map(f => { try { return JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); } catch { return null; } }).filter(e => e && e.id && e.showId);
  episodes.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.number || 0) - (a.number || 0));
  cache = { mtime, episodes, index: buildIndex(episodes) };
  return episodes;
}

// 每集拆成可搜尋片段：標題、描述、標籤、各段落、逐字稿
function buildIndex(episodes) {
  const segs = [];
  for (const e of episodes) {
    segs.push({ ep: e, kind: '標題', text: `${e.episodeLabel || ''} ${e.title || ''} ${e.originalTitle || ''}`, time: null });
    if (e.description) segs.push({ ep: e, kind: '說明', text: e.description, time: null });
    if (e.tags?.length) segs.push({ ep: e, kind: '標籤', text: e.tags.join('、'), time: null });
    for (const s of e.sections || []) for (const it of s.items || []) segs.push({ ep: e, kind: s.title, sectionId: s.id, text: `${it.title || ''}：${it.text || ''}${it.source ? `（${it.source}）` : ''}`, time: it.time || null });
    for (const t of e.transcript || []) segs.push({ ep: e, kind: '逐字稿', text: t.text, time: t.time || t.start || null });
  }
  return segs.map(s => ({ ...s, folded: fold(s.text) }));
}

function expandQuery(q) {
  const terms = fold(q).split(/\s+/).filter(Boolean);
  return terms.map(t => {
    const group = ALIASES.find(g => g.some(a => fold(a) === t || (t.length >= 2 && fold(a).includes(t) && fold(a).length <= t.length + 2)));
    return group ? [...new Set([t, ...group.map(fold)])] : [t];
  });
}

function snippet(text, term) {
  const i = fold(text).indexOf(term);
  if (i < 0) return text.slice(0, 80);
  const a = Math.max(0, i - 30), b = Math.min(text.length, i + term.length + 50);
  return { before: (a > 0 ? '…' : '') + text.slice(a, i), hit: text.slice(i, i + term.length), after: text.slice(i + term.length, b) + (b < text.length ? '…' : '') };
}

function search(q, { show = 'all', scope = 'all', limit = 50 } = {}) {
  load();
  const groups = expandQuery(q);
  if (!groups.length) return { query: q, results: [], total: 0 };
  const results = [];
  for (const s of cache.index || []) {
    if (show !== 'all' && s.ep.showId !== show) continue;
    if (scope === 'transcript' && s.kind !== '逐字稿') continue;
    if (scope === 'notes' && s.kind === '逐字稿') continue;
    let matched = null, all = true;
    for (const g of groups) { const t = g.find(x => s.folded.includes(x)); if (!t) { all = false; break; } matched = matched || t; }
    if (!all) continue;
    results.push({ episodeId: s.ep.id, showId: s.ep.showId, showName: s.ep.showName, episodeLabel: s.ep.episodeLabel, title: s.ep.title, date: s.ep.date, kind: s.kind, sectionId: s.sectionId || null, time: s.time, snippet: snippet(s.text, matched), terms: groups.flat() });
  }
  return { query: q, expanded: groups, total: results.length, results: results.slice(0, limit) };
}

function list(show = 'all') {
  const eps = load();
  const shows = SHOWS.map(s => ({ ...s, episodeCount: eps.filter(e => e.showId === s.id).length }));
  const items = eps.filter(e => show === 'all' || e.showId === show).map(e => ({ id: e.id, showId: e.showId, showName: e.showName, episodeLabel: e.episodeLabel, title: e.title, date: e.date, duration: e.duration, summaryImage: e.summaryImage || null, tags: (e.tags || []).slice(0, 8), reportStatus: e.reportStatus }));
  return { shows, episodes: items, total: eps.length };
}

function get(id) { return load().find(e => e.id === id) || null; }

module.exports = { SHOWS, ALIASES, load, search, list, get, expandQuery, buildIndex, _reset: () => { cache = { mtime: 0, episodes: [] }; } };
