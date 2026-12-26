'use strict';
// 回測用歷史資料下載（只在本機跑，不進每晚排程）。可中斷續跑：已下載的檔案不重抓。
// 用法：node tools/backtest/fetch.js <快取目錄> <prices|mops|inst-tse|inst-otc> [state 分支目錄]
const fs = require('fs');
const path = require('path');
const { parseRevenueMops } = require('../../sources/fundamentals');
const { parseIncomeMops } = require('../../sources/growth');
const { parseT86, parseTpexInst } = require('../../sources/inst');

const [CACHE, WHAT, STATE] = process.argv.slice(2);
const UA = 'Mozilla/5.0 (compatible; SectorRadarTW/1.0)';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const file = k => path.join(CACHE, k + '.json');
const has = k => fs.existsSync(file(k));
const save = (k, v) => { fs.mkdirSync(path.dirname(file(k)), { recursive: true }); fs.writeFileSync(file(k), JSON.stringify(v)); };
const FIRST_SIGNAL = '2021-01', LAST_SIGNAL = '2026-12';

// 證交所體系對連續請求會回 307 暫時封鎖：固定間隔，被擋就等 20 秒並逐次加長，連續 8 次就停
async function polite(url, opt, gap) {
  for (let blocked = 0; ;) {
    await sleep(gap);
    let status = 0;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, ...(opt?.headers || {}) }, method: opt?.method, body: opt?.body, redirect: 'manual', signal: AbortSignal.timeout(60000) });
      status = r.status;
      if (r.ok) return Buffer.from(await r.arrayBuffer());
    } catch (e) { status = e.name; }
    if (++blocked > 8) throw new Error(`${url} 連續失敗（${status}）`);
    console.log(`  ${status}，等 ${blocked * 20} 秒`);
    await sleep(blocked * 20000);
  }
}
function months(a, b) { const out = []; let [y, m] = a.split('-').map(Number); for (;;) { const k = `${y}-${String(m).padStart(2, '0')}`; if (k > b) return out; out.push(k); if (++m > 12) { m = 1; y++; } } }

async function prices() {
  const uni = JSON.parse(fs.readFileSync(path.join(STATE, 'tw/universe.json')));
  const list = ['^TWII', '0050.TW', ...uni.stocks.map(s => s.code + (s.market === 'tse' ? '.TW' : '.TWO'))];
  let i = 0, bad = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < list.length) {
      const sym = list[i++], k = 'px/' + sym.replace('^', '_');
      if (has(k)) continue;
      for (let t = 0; t < 4; t++) {
        try {
          const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=10y&interval=1d`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
          if (r.status === 404) { bad++; save(k, []); break; }
          if (!r.ok) throw new Error('HTTP ' + r.status);
          const x = (await r.json()).chart.result[0], q = x.indicators.quote[0], adj = x.indicators.adjclose?.[0]?.adjclose || q.close;
          // [日期, 收盤（未還原股利）, 還原收盤, 成交股數]
          save(k, (x.timestamp || []).map((ts, j) => [new Date((ts + 28800) * 1000).toISOString().slice(0, 10), q.close[j], adj[j], q.volume[j]]).filter(b => b[1] != null));
          break;
        } catch (e) { if (t === 3) { bad++; console.log(sym, e.message); } await sleep(5000 * (t + 1)); }
      }
      if (i % 200 === 0) console.log('prices', i, '/', list.length, 'bad', bad);
      await sleep(150);
    }
  }));
  console.log('prices done, bad', bad);
}

async function mops() {
  const seasons = []; for (let y = 2026; y >= 2019; y--) for (let q = 4; q >= 1; q--) if (`${y}Q${q}` <= '2026Q3') seasons.push([y, q]);
  for (const [y, q] of seasons) for (const mk of ['sii', 'otc']) {
    const k = `fin/${y}Q${q}-${mk}`; if (has(k)) continue;
    const b = await polite('https://mopsov.twse.com.tw/mops/web/ajax_t163sb04', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `encodeURIComponent=1&step=1&firstin=1&off=1&isQuery=Y&TYPEK=${mk}&year=${y - 1911}&season=0${q}` }, 9000);
    const p = parseIncomeMops(b.toString('utf8')); save(k, p); console.log(k, Object.keys(p).length);
  }
  for (const ym of months('2020-07', '2026-11').reverse()) for (const mk of ['sii', 'otc']) {
    const k = `rev/${ym}-${mk}`; if (has(k)) continue;
    const st = STATE && path.join(STATE, `tw/revenue/${ym}.json`);
    if (st && fs.existsSync(st)) { save(k, JSON.parse(fs.readFileSync(st))[mk === 'sii' ? 'tse' : 'otc']); continue; }
    const [y, m] = ym.split('-').map(Number);
    const p = parseRevenueMops(new TextDecoder('big5').decode(await polite(`https://mopsov.twse.com.tw/nas/t21/${mk}/t21sc03_${y - 1911}_${m}_0.html`, null, 7000)));
    save(k, p); console.log(k, Object.keys(p).length);
  }
  console.log('mops done');
}

// 每月訊號日（16 日起第一個交易日）往前 10 個交易日的三大法人
async function inst(mk) {
  const days = JSON.parse(fs.readFileSync(file('px/_TWII'))).map(b => b[0]);
  for (const ym of months(FIRST_SIGNAL, LAST_SIGNAL).reverse()) {
    const i = days.findIndex(d => d >= ym + '-16'); if (i < 0) continue;
    for (const d of days.slice(i - 9, i + 1)) {
      const k = `inst/${d}-${mk}`; if (has(k)) continue;
      const u = mk === 'tse' ? `https://www.twse.com.tw/rwd/zh/fund/T86?date=${d.replace(/-/g, '')}&selectType=ALLBUT0999&response=json` : `https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date=${d.replace(/-/g, '/')}&response=json`;
      const j = JSON.parse((await polite(u, null, mk === 'tse' ? 5000 : 3000)).toString());
      save(k, (mk === 'tse' ? parseT86(j) : parseTpexInst(j)) || {});
    }
    console.log('inst', mk, ym);
  }
  console.log('inst done', mk);
}
({ prices, mops, 'inst-tse': () => inst('tse'), 'inst-otc': () => inst('otc') })[WHAT]().catch(e => { console.error(e.message); process.exit(1); });
