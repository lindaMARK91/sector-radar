'use strict';
// 美股：沿用參考站六族群、60 檔觀察名單。Yahoo 1 分 K（延遲約 15 分）。
const { mapLimit } = require('../lib/http');
const store = require('../lib/store');
const { pct, avg } = require('../lib/num');
const yahoo = require('./yahoo');

const WATCHLIST = [
  ['能源／油氣', 'PUMP', 'ProPetro Holding'], ['能源／油氣', 'PBF', 'PBF Energy'], ['能源／油氣', 'PTEN', 'Patterson-UTI Energy'], ['能源／油氣', 'HP', 'Helmerich & Payne'], ['能源／油氣', 'BKR', 'Baker Hughes'], ['能源／油氣', 'NOV', 'NOV'], ['能源／油氣', 'FTI', 'TechnipFMC'], ['能源／油氣', 'HAL', 'Halliburton'], ['能源／油氣', 'NE', 'Noble Corporation'], ['能源／油氣', 'VAL', 'Valaris'],
  ['零售／消費', 'GME', 'GameStop'], ['零售／消費', 'COST', 'Costco Wholesale'], ['零售／消費', 'ODD', 'ODDITY Tech'], ['零售／消費', 'ONON', 'On Holding'], ['零售／消費', 'VNCE', 'Vince Holding'], ['零售／消費', 'KSS', "Kohl's"], ['零售／消費', 'RL', 'Ralph Lauren'], ['零售／消費', 'ANF', 'Abercrombie & Fitch'], ['零售／消費', 'UTZ', 'Utz Brands'], ['零售／消費', 'HZO', 'MarineMax'],
  ['軟體', 'MELI', 'MercadoLibre'], ['軟體', 'NIQ', 'NIQ Global Intelligence'], ['軟體', 'APP', 'AppLovin'], ['軟體', 'TEAM', 'Atlassian'], ['軟體', 'PTC', 'PTC'], ['軟體', 'TTAN', 'ServiceTitan'], ['軟體', 'U', 'Unity Software'], ['軟體', 'ADSK', 'Autodesk'], ['軟體', 'MNDY', 'monday.com'], ['軟體', 'SDGR', 'Schrödinger'],
  ['醫藥醫療', 'CRL', 'Charles River Laboratories'], ['醫藥醫療', 'ATRC', 'AtriCure'], ['醫藥醫療', 'HTFL', 'HeartFlow'], ['醫藥醫療', 'ILMN', 'Illumina'], ['醫藥醫療', 'CDNA', 'CareDx'], ['醫藥醫療', 'CAI', 'Caris Life Sciences'], ['醫藥醫療', 'CERT', 'Certara'], ['醫藥醫療', 'TEM', 'Tempus AI'], ['醫藥醫療', 'TWST', 'Twist Bioscience'], ['醫藥醫療', 'SENS', 'Senseonics Holdings'],
  ['資安', 'CVLT', 'Commvault'], ['資安', 'RBRK', 'Rubrik'], ['資安', 'OKTA', 'Okta'], ['資安', 'FTNT', 'Fortinet'], ['資安', 'NET', 'Cloudflare'], ['資安', 'DT', 'Dynatrace'], ['資安', 'TENB', 'Tenable'], ['資安', 'ZS', 'Zscaler'], ['資安', 'QLYS', 'Qualys'], ['資安', 'ESTC', 'Elastic'],
  ['生技製藥', 'DFTX', 'Definium Therapeutics'], ['生技製藥', 'FTH', 'Faeth Therapeutics'], ['生技製藥', 'XERS', 'Xeris Biopharma'], ['生技製藥', 'FDMT', '4D Molecular Therapeutics'], ['生技製藥', 'DNA', 'Ginkgo Bioworks'], ['生技製藥', 'REPL', 'Replimune'], ['生技製藥', 'CORT', 'Corcept Therapeutics'], ['生技製藥', 'IBRX', 'ImmunityBio'], ['生技製藥', 'NVAX', 'Novavax'], ['生技製藥', 'MRNA', 'Moderna'],
].map(([sector, code, name]) => ({ sector, code, name }));

// 分鐘欄位：以最後一根 1 分 K 收盤相對 N 分鐘前收盤的「滾動報酬」
function rollingReturns(bars, previousClose) {
  const last = bars.at(-1);
  if (!last) return { day: null, 5: null, 15: null, 30: null, 60: null };
  const at = mins => { const t = last.t - mins * 60000; let b = null; for (const x of bars) { if (x.t <= t) b = x; else break; } return b; };
  const r = m => { const b = at(m); return b ? pct(last.c, b.c) : null; };
  return { day: pct(last.c, previousClose), 5: r(5), 15: r(15), 30: r(30), 60: r(60) };
}

async function updateLive({ concurrency = 4 } = {}) {
  const daily = store.get('us/daily', { avgVolume: {} });
  const res = await mapLimit(WATCHLIST, concurrency, async w => ({ w, c: await yahoo.chart(w.code, { range: '1d', interval: '1m' }) }));
  const stocks = [], missing = [];
  for (const r of res) {
    if (r?.error || !r?.c?.bars?.length) { missing.push(r?.w?.code); continue; }
    const { w, c } = r;
    const vol = c.bars.reduce((a, b) => a + (b.v || 0), 0);
    const av = daily.avgVolume[w.code];
    stocks.push({ ...w, price: c.meta.price, previousClose: c.meta.previousClose, volume: vol, avgVolume20: av ?? null, returns: rollingReturns(c.bars, c.meta.previousClose), marketTime: c.meta.marketTime, lastBar: new Date(c.bars.at(-1).t).toISOString() });
  }
  if (!stocks.length) throw new Error('美股報價全數失敗');
  const live = { source: 'YAHOO_US', delayMinutes: 15, sourceTimeFrame: '1m', returnsBasis: '滾動報酬：最後一根 1 分 K 收盤對 N 分鐘前收盤', fetchedAt: new Date().toISOString(), sourceTime: stocks.map(s => s.lastBar).sort().at(-1), stocks, missingCodes: missing.filter(Boolean), total: WATCHLIST.length };
  store.set('us/live', live);
  return live;
}

async function updateDaily({ concurrency = 4 } = {}) {
  const res = await mapLimit(WATCHLIST, concurrency, async w => ({ w, c: await yahoo.chart(w.code, { range: '6mo', interval: '1d' }) }));
  const avgVolume = {}, history = {};
  for (const r of res) { if (!r?.c) continue; const bars = r.c.bars; avgVolume[r.w.code] = avg(bars.slice(-21, -1).map(b => b.v)); history[r.w.code] = bars.map(b => [b.t, b.c, b.v, b.h]); }
  const d = { fetchedAt: new Date().toISOString(), avgVolume, history };
  store.set('us/daily', d);
  return { count: Object.keys(avgVolume).length };
}

module.exports = { WATCHLIST, rollingReturns, updateLive, updateDaily };
