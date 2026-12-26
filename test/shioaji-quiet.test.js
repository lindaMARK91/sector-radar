'use strict';
// 永豐套件的連線訊息不可出現在公開的執行紀錄（用假的 shioaji 模組模擬，不連線）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const FAKE = `
import os, sys
from types import SimpleNamespace as N
os.write(1, b"LEAK-import\\n")
class Shioaji:
    def __init__(self, simulation=False):
        self.Contracts = N(Stocks={"2330": "2330"})
    def login(self, **k):
        os.write(1, b"LEAK-fd1\\n"); os.write(2, b"LEAK-fd2\\n"); print("LEAK-print"); print("LEAK-err", file=sys.stderr)
        if os.environ.get("FAKE_FAIL"): raise RuntimeError("login failed for Z000000000 acct 1234567")
        return []
    def snapshots(self, cs):
        return [N(code=c, close=100, change_price=1, total_volume=2, high=101, low=99) for c in cs]
    def logout(self): os.write(1, b"LEAK-logout\\n")
`;

function run(script, args = [], env = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sj-'));
  try {
    fs.mkdirSync(path.join(tmp, 'tw'));
    fs.writeFileSync(path.join(tmp, 'shioaji.py'), FAKE);
    fs.writeFileSync(path.join(tmp, 'tw/universe.json'), JSON.stringify({ stocks: [{ code: '2330' }] }));
    const r = spawnSync('python3', [path.join(__dirname, '..', 'scripts', script), ...args], { encoding: 'utf8', env: { ...process.env, PYTHONPATH: tmp, PYTHONDONTWRITEBYTECODE: '1', DATA_DIR: tmp, SHIOAJI_API_KEY: 'k', SHIOAJI_SECRET_KEY: 's', ...env } });
    const f = path.join(tmp, 'tw/sj-live.json');
    return { status: r.status, log: r.stdout + r.stderr, data: fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

test('快照成功：紀錄只有自己的訊息，快照檔照常產生', () => {
  const r = run('shioaji_snapshot.py');
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.log, '永豐快照 1 檔，缺 0 檔\n');
  assert.strictEqual(r.data.delayMinutes, 0);
  assert.deepStrictEqual(r.data.quotes, [{ code: '2330', price: 100, previousClose: 99, volume: 2000, high: 101, low: 99 }]);
});

test('登入失敗：看得到原因，但證號與帳號會遮掉', () => {
  for (const [s, a] of [['shioaji_snapshot.py', []], ['shioaji_sim_test.py', ['check']]]) {
    const r = run(s, a, { FAKE_FAIL: '1' });
    assert.strictEqual(r.status, 1);
    assert.match(r.log, /RuntimeError：login failed for \*\*\* acct \*\*\*/);
    assert.doesNotMatch(r.log, /LEAK|Z000000000|1234567/);
  }
});
