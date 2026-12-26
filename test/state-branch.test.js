'use strict';
// state 分支是公開的：盤中報價與永豐即時快照不可被存進去
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PRIVATE = ['tw/live.json', 'tw/sj-live.json', 'jp/live.json', 'us/live.json', 'index/us-quotes.json'];

// 取出 site.yml「儲存資料到 state 分支」實際執行的指令
function saveScript() {
  const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/site.yml'), 'utf8');
  const block = yml.split('- name: 儲存資料到 state 分支\n')[1].split(/\n {6}- /)[0];
  return block.split('run: |\n')[1].replace(/^ {10}/gm, '');
}

test('儲存步驟：已在分支裡的永豐快照會被移除，新的也不會存入', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'state-'));
  try {
    const data = path.join(tmp, 'data');
    const git = (...a) => execFileSync('git', ['-C', data, ...a], { encoding: 'utf8' });
    const put = (f, v) => { fs.mkdirSync(path.dirname(path.join(data, f)), { recursive: true }); fs.writeFileSync(path.join(data, f), v); };
    execFileSync('git', ['init', '-q', '--bare', path.join(tmp, 'origin.git')]);
    execFileSync('git', ['init', '-q', '-b', 'state', data]);
    git('config', 'user.name', 't'); git('config', 'user.email', 't@example.com'); git('config', 'commit.gpgsign', 'false');
    git('remote', 'add', 'origin', path.join(tmp, 'origin.git'));
    for (const f of [...PRIVATE, 'tw/daily.json']) put(f, 'old');
    git('add', '-A'); git('commit', '-q', '-m', 'old');
    for (const f of [...PRIVATE, 'tw/daily.json']) put(f, 'new');
    // 刻意不放 .gitignore：單靠儲存步驟也要擋得住
    execFileSync('bash', ['-e', '-c', saveScript()], { cwd: tmp });
    assert.deepStrictEqual(git('ls-tree', '-r', '--name-only', 'origin/state').trim().split('\n'), ['tw/daily.json']);
    assert.strictEqual(git('show', 'origin/state:tw/daily.json'), 'new');
    assert.ok(fs.existsSync(path.join(data, 'tw/sj-live.json')), '只從分支移除，工作目錄的檔案保留');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('ci-run.js 寫入的 .gitignore 涵蓋所有不可公開的報價檔', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts/ci-run.js'), 'utf8');
  const line = src.split('\n').find(l => l.includes('writeFileSync(gi'));
  for (const f of PRIVATE) assert.ok(line.includes(`'${f}'`), f);
});
