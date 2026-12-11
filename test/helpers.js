'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
// 每個測試檔使用獨立的暫存資料目錄
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-test-'));
process.env.DATA_DIR = dir;
process.env.ENABLE_SCHEDULER = '0';
process.env.ADMIN_TOKEN = 'test-token';
const fx = name => path.join(__dirname, 'fixtures', name);
const json = name => JSON.parse(fs.readFileSync(fx(name), 'utf8'));
module.exports = { dir, fx, json };
