'use strict';
// 檔案型儲存：原子寫入、記憶體快取、排程執行紀錄。部署時把 DATA_DIR 掛到持久磁碟。
const fs = require('fs');
const path = require('path');
const config = require('./config');
const mem = new Map();

function file(key) { return path.join(config.dataDir, key.replace(/[^a-zA-Z0-9_\-/.]/g, '_') + '.json'); }

function get(key, fallback = null) {
  if (mem.has(key)) return mem.get(key);
  try { const v = JSON.parse(fs.readFileSync(file(key), 'utf8')); mem.set(key, v); return v; }
  catch { return fallback; }
}

function set(key, value) {
  const f = file(key);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, f);
  mem.set(key, value);
  return value;
}

function list(prefix) {
  const dir = path.join(config.dataDir, prefix);
  try { return fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => prefix + '/' + f.slice(0, -5)).sort(); }
  catch { return []; }
}

function clearMemory() { mem.clear(); }

// 執行紀錄：保留最近 500 筆
function logRun(entry) {
  const log = get('meta/job-log', []);
  log.unshift({ at: new Date().toISOString(), ...entry });
  set('meta/job-log', log.slice(0, 500));
}

// 來源狀態：最後成功時間、最後錯誤
function status(name, patch) {
  const all = get('meta/status', {});
  if (patch) { all[name] = { ...(all[name] || {}), ...patch }; set('meta/status', all); }
  return all[name] || {};
}

module.exports = { get, set, list, logRun, status, clearMemory, file };
