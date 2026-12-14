'use strict';
// 個股動態：把重大訊息、月營收、財報、籌碼、技術面與族群輪動整理成一條條事件（不呼叫 AI，全部由程式依規則產生）
const { request } = require('../lib/http');
const store = require('../lib/store');
const { num, avg } = require('../lib/num');
const time = require('../lib/time');
const tw = require('./tw');
const { volumeLots: instVolume } = require('./inst');
const sgn0 = n => (n > 0 ? '+' : '') + Number(n || 0).toLocaleString('zh-TW');

const KEEP_DAYS = 21;
const today = () => time.parts(new Date(), time.ZONES.TW).date;
const daysAgo = (iso, n) => new Date(Date.parse(iso) - n * 86400000).toISOString().slice(0, 10);
const r1 = x => (x == null ? null : Math.round(x * 10) / 10);
const fmtYi = k => (k == null ? '—' : (k / 1e5).toLocaleString('zh-TW', { maximumFractionDigits: 2 }) + ' 億元'); // 仟元 → 億元
const sgn = (x, d = 1) => (x == null ? '—' : (x > 0 ? '+' : '') + x.toFixed(d));
const hhmm = t => { const s = String(t || '').padStart(6, '0'); return `${s.slice(0, 2)}:${s.slice(2, 4)}`; };

// ---------- 重大訊息：每次抓最新一批，依日期累積 ----------
function parseAnnouncements(rows, market) {
  return (rows || []).map(r => ({
    code: String(r['公司代號'] || r.SecuritiesCompanyCode || '').trim(), name: String(r['公司名稱'] || r.CompanyName || '').trim(), market,
    date: time.rocToIso(r['發言日期']), time: hhmm(r['發言時間']), title: String(r['主旨 '] ?? r['主旨'] ?? '').replace(/\s+/g, ' ').trim(),
    clause: String(r['符合條款'] || '').trim(), body: String(r['說明'] || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, 600),
  })).filter(a => a.code && a.title && a.date);
}

async function updateAnnouncements() {
  const [a, b] = await Promise.allSettled([request('https://openapi.twse.com.tw/v1/opendata/t187ap04_L', { timeout: 40000 }), request('https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap04_O', { timeout: 40000 })]);
  const rows = [...(a.status === 'fulfilled' ? parseAnnouncements(a.value, 'tse') : []), ...(b.status === 'fulfilled' ? parseAnnouncements(b.value, 'otc') : [])];
  if (!rows.length && a.status === 'rejected') throw a.reason;
  const byDate = new Map();
  for (const r of rows) { if (!byDate.has(r.date)) byDate.set(r.date, []); byDate.get(r.date).push(r); }
  let added = 0;
  for (const [d, list] of byDate) {
    const key = `tw/announce/${d}`;
    const cur = store.get(key) || { date: d, items: [] };
    const seen = new Set(cur.items.map(x => `${x.code}|${x.time}|${x.title}`));
    for (const x of list) { const k = `${x.code}|${x.time}|${x.title}`; if (!seen.has(k)) { cur.items.push(x); seen.add(k); added++; } }
    cur.items.sort((p, q) => q.time.localeCompare(p.time));
    store.set(key, cur);
  }
  // 舊的個股公告快取也一併更新，個股面板沿用
  for (const mk of ['tse', 'otc']) store.set(`tw/announcements-${mk}`, { fetchedAt: new Date().toISOString(), rows: rows.filter(r => r.market === mk).map(({ code, date, title }) => ({ code, date, title })) });
  return { fetched: rows.length, added, twse: a.status, tpex: b.status };
}

// ---------- 財報（綜合損益表，累計數）：每季第一次看到某公司時記下日期 ----------
const FIN_KINDS = ['ci', 'basi', 'bd', 'fh', 'ins', 'mim'];
function parseFinancials(rows) {
  const out = {}; let season = null;
  for (const r of rows || []) {
    const code = String(r['公司代號'] || r.SecuritiesCompanyCode || '').trim();
    if (!tw.isCommon(code)) continue;
    const y = Number(r['年度'] || r.Year) + 1911, s = Number(r['季別'] || r.Season);
    if (!y || !s) continue;
    season = season || `${y}Q${s}`;
    out[code] = { rev: num(r['營業收入'] ?? r['收益合計'] ?? r['淨收益']), gross: num(r['營業毛利（毛損）淨額'] ?? r['營業毛利（毛損）']), op: num(r['營業利益（損失）']), net: num(r['淨利（淨損）歸屬於母公司業主'] ?? r['本期淨利（淨損）'] ?? r['本期稅後淨利（淨損）']), eps: num(r['基本每股盈餘（元）']) };
  }
  return { season, stocks: out };
}

// 資產負債表（千元）：總資產、總負債、母公司權益、流動資產／負債、每股淨值
function parseBalance(rows) {
  const out = {}; let season = null;
  const pick = (r, ...ks) => { for (const k of ks) { const v = num(r[k]); if (v != null) return v; } return null; };
  for (const r of rows || []) {
    const code = String(r['公司代號'] || r.SecuritiesCompanyCode || '').trim();
    if (!tw.isCommon(code)) continue;
    const y = Number(r['年度'] || r.Year) + 1911, s = Number(r['季別'] || r.Season);
    if (!y || !s) continue;
    season = season || `${y}Q${s}`;
    out[code] = { assets: pick(r, '資產總計', '資產總額'), liab: pick(r, '負債總計', '負債總額'), equity: pick(r, '歸屬於母公司業主之權益合計', '歸屬於母公司業主權益合計', '歸屬於母公司業主之權益', '權益總計', '權益總額'), curA: pick(r, '流動資產'), curL: pick(r, '流動負債'), nav: pick(r, '每股參考淨值') };
  }
  return { season, stocks: out };
}

async function updateFinancials() {
  const inc = [...FIN_KINDS.map(k => `https://openapi.twse.com.tw/v1/opendata/t187ap06_L_${k}`), ...FIN_KINDS.map(k => `https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap06_O_${k}`)];
  const bal = [...FIN_KINDS.map(k => `https://openapi.twse.com.tw/v1/opendata/t187ap07_L_${k}`), ...FIN_KINDS.map(k => `https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap07_O_${k}`)];
  const get = urls => Promise.allSettled(urls.map(u => request(u, { timeout: 60000, retries: 1 })));
  const [ri, rb] = [await get(inc), await get(bal)];
  const bySeason = new Map(), bsBySeason = new Map();
  for (const r of ri) if (r.status === 'fulfilled' && Array.isArray(r.value)) { const p = parseFinancials(r.value); if (p.season) bySeason.set(p.season, { ...(bySeason.get(p.season) || {}), ...p.stocks }); }
  for (const r of rb) if (r.status === 'fulfilled' && Array.isArray(r.value)) { const p = parseBalance(r.value); if (p.season) bsBySeason.set(p.season, { ...(bsBySeason.get(p.season) || {}), ...p.stocks }); }
  if (!bySeason.size) throw new Error('財報 OpenAPI 沒有資料');
  const d = today(); let added = 0, balance = 0;
  for (const [season, stocks] of bySeason) {
    const key = `tw/fin/${season}`;
    const cur = store.get(key);
    const first = !cur; // 第一次收錄的季別：公布日不明，不產生事件
    const next = cur || { season, bootstrap: d, stocks: {} };
    for (const [code, v] of Object.entries(stocks)) { if (!next.stocks[code]) { next.stocks[code] = { ...v, seen: first ? null : d }; if (!first) added++; } else Object.assign(next.stocks[code], v); }
    const bs = bsBySeason.get(season) || {};
    for (const [code, v] of Object.entries(bs)) if (next.stocks[code]) { next.stocks[code].bs = v; balance++; }
    store.set(key, next);
  }
  return { seasons: [...bySeason.keys()], companies: [...bySeason.values()].reduce((s, x) => s + Object.keys(x).length, 0), balance, added };
}

// 財報趨勢（個股面板用）：每季的累計與單季數字、毛利率、營益率、淨利率、年化 ROE、負債比、流動比
function loadSeasons(n = 12) { return store.list('tw/fin').slice(-n - 1).map(k => store.get(k)).filter(Boolean); }
function finHistory(code, n = 12, seasons = loadSeasons(n)) {
  const by = new Map(seasons.map(s => [s.season, s.stocks[code]]).filter(([, v]) => v));
  const out = [];
  for (const s of seasons) {
    const v = by.get(s.season); if (!v) continue;
    const [y, q] = s.season.split('Q').map(Number);
    const prev = q > 1 ? by.get(`${y}Q${q - 1}`) : null;
    const single = k => q === 1 ? v[k] : prev && v[k] != null && prev[k] != null ? v[k] - prev[k] : null; // 單季＝本季累計－上季累計
    const qRev = single('rev'), qGross = single('gross'), qOp = single('op'), qNet = single('net');
    const pct = (a, b) => (a != null && b ? r1(a / b * 100) : null);
    const bs = v.bs || null;
    out.push({ season: s.season, eps: v.eps, quarterEps: q === 1 ? v.eps : prev?.eps != null && v.eps != null ? Math.round((v.eps - prev.eps) * 100) / 100 : null,
      rev: v.rev, qRev, grossMargin: pct(v.gross, v.rev), opMargin: v.gross == null ? null : pct(v.op, v.rev), netMargin: v.gross == null ? null : pct(v.net, v.rev), // 金融業沒有毛利、營收口徑不同，不算淨利率
      qGrossMargin: pct(qGross, qRev), qOpMargin: v.gross == null ? null : pct(qOp, qRev), qNetMargin: v.gross == null ? null : pct(qNet, qRev),
      roe: bs?.equity > 0 && v.net != null ? r1(v.net / bs.equity * 100 * 4 / q) : null, // 累計淨利年化 ÷ 期末母公司權益
      debtRatio: bs?.assets ? r1(bs.liab / bs.assets * 100) : null, currentRatio: bs?.curL ? r1(bs.curA / bs.curL * 100) : null, nav: bs?.nav ?? null });
  }
  return out.slice(-n);
}
// 每家最新一季重點（盤後資料「財報」分頁用）
function finLatestAll() {
  const seasons = loadSeasons(2), out = {};
  const codes = new Set(seasons.flatMap(x => Object.keys(x.stocks)));
  for (const c of codes) { const l = finHistory(c, 1, seasons).at(-1); if (l) out[c] = l; }
  return out;
}
// 最近一季財報（動態與舊版面板用）
function finFor(code) {
  const h = finHistory(code, 2); const last = h.at(-1);
  if (!last) return null;
  const raw = store.get(`tw/fin/${last.season}`)?.stocks[code] || {};
  return { ...raw, ...last, history: finHistory(code) };
}

function build({ fundamentals, rotation } = {}) {
  const uni = store.get('tw/universe');
  const info = new Map((uni?.stocks || []).map(s => [s.code, s]));
  const end = today(), start = daysAgo(end, KEEP_DAYS);
  const ev = [];
  const push = e => { if (e.d >= start) ev.push(e); };

  // 1) 重大訊息
  for (const k of store.list('tw/announce').filter(k => k.split('/').pop() >= start)) {
    for (const a of store.get(k)?.items || []) {
      if (!info.has(a.code)) continue; // 只收普通股
      push({ d: a.date, t: a.time, c: a.code, k: 'ann', h: a.title, x: a.body, hot: 1 });
    }
  }

  // 2) 月營收：最新兩個月，每家一則；日期用第一次看到的日子，沒有就用次月 10 日
  const revKeys = store.list('tw/revenue').slice(-2);
  const rs = fundamentals?.revStats;
  for (const k of revKeys) {
    const mo = store.get(k); if (!mo) continue;
    const [y, m] = mo.month.split('-').map(Number);
    const fallback = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-10`;
    for (const mk of ['tse', 'otc']) for (const [code, r] of Object.entries(mo[mk] || {})) {
      if (!info.has(code) || r.rev == null) continue;
      const st = rs?.stocks[code]?.month === mo.month ? rs.stocks[code] : null;
      const tags = [];
      if (st?.newHigh) tags.push(`創 ${st.highOf} 個月新高${st.highStreak > 1 ? `（連續 ${st.highStreak} 個月）` : ''}`);
      if (st?.yoyStreak >= 6) tags.push(`連續 ${st.yoyStreak >= 35 ? '35 個月以上' : st.yoyStreak + ' 個月'}年增`);
      const hot = st?.newHigh || (r.yoy != null && (r.yoy >= 50 || r.yoy <= -40) && r.rev >= 1e5) ? 1 : 0;
      push({ d: mo.seen?.[code] || fallback, t: null, c: code, k: 'rev', h: `${m} 月營收 ${fmtYi(r.rev)}，年增 ${sgn(r.yoy)}%、月增 ${sgn(r.mom)}%`, x: [tags.join('，'), r.cumYoy != null ? `今年累計年增 ${sgn(r.cumYoy)}%` : '', r.note ? `公司說明：${r.note}` : ''].filter(Boolean).join('｜'), hot, tag: st?.newHigh ? '新高' : null });
    }
  }

  // 3) 財報：只有收錄之後才公布的公司才有日期
  for (const k of store.list('tw/fin').slice(-2)) {
    const s = store.get(k); if (!s) continue;
    const [, q] = s.season.split('Q');
    for (const [code, v] of Object.entries(s.stocks)) {
      if (!v.seen || !info.has(code)) continue;
      const f = finFor(code);
      push({ d: v.seen, t: null, c: code, k: 'fin', h: `${s.season.replace('Q', ' 年第 ')} 季財報：${q === '1' ? '' : `前 ${q} 季`}EPS ${v.eps ?? '—'} 元${f?.quarterEps != null && q !== '1' ? `（單季 ${f.quarterEps} 元）` : ''}`, x: `毛利率 ${f?.grossMargin ?? '—'}%、營益率 ${f?.opMargin ?? '—'}%；營收 ${fmtYi(v.rev)}`, hot: 1 });
    }
  }

  // 4) 技術面：近 10 個交易日，放量突破 60 日高點、爆量大漲／大跌
  const hist = tw.loadHistory(75);
  for (let i = Math.max(61, hist.length - 10); i < hist.length; i++) {
    const day = hist[i];
    for (const mk of ['tse', 'otc']) for (const [code, x] of Object.entries(day[mk] || {})) {
      if (!info.has(code) || x.close == null || !x.volume) continue;
      const prevClose = (hist[i - 1][mk][code] || hist[i - 1].tse[code] || hist[i - 1].otc[code])?.close;
      if (!prevClose) continue;
      const vols = [], highs = [];
      for (let j = i - 60; j < i; j++) { const y = hist[j][mk][code]; if (y?.high != null) highs.push(y.high); if (j >= i - 20 && y?.volume != null) vols.push(y.volume); }
      const av = avg(vols), h60 = highs.length >= 40 ? Math.max(...highs) : null;
      const chg = (x.close / prevClose - 1) * 100, vr = av ? x.volume / av : null;
      if (x.volume < 500000 || vr == null) continue; // 成交量太小（< 500 張）不列
      if (h60 != null && x.close > h60 && vr >= 2) push({ d: day.date, t: '14:30', c: code, k: 'tech', h: `放量突破 60 日高點，收 ${x.close}（${sgn(chg)}%）`, x: `成交量為 20 日均量的 ${vr.toFixed(1)} 倍；前 60 日最高 ${h60}`, hot: 1 });
      else if (vr >= 3 && Math.abs(chg) >= 5) push({ d: day.date, t: '14:30', c: code, k: 'tech', h: `爆量${chg > 0 ? '大漲' : '大跌'} ${sgn(chg)}%，收 ${x.close}`, x: `成交量為 20 日均量的 ${vr.toFixed(1)} 倍`, hot: 1 });
    }
  }

  // 5) 籌碼：集保千張大戶週變化 ≥ 1 個百分點；融資單日增加 ≥ 30% 且 ≥ 2,000 張
  const td = fundamentals?.tdcc;
  if (td?.date && td.prevDate) for (const [code, t] of Object.entries(td.stocks)) {
    if (!info.has(code) || t.bigChg1 == null || Math.abs(t.bigChg1) < 1) continue;
    push({ d: td.date, t: null, c: code, k: 'chip', h: `千張大戶比例${t.bigChg1 > 0 ? '增加' : '減少'} ${Math.abs(t.bigChg1).toFixed(2)} 個百分點，來到 ${t.bigPct}%`, x: `股東人數週變化 ${sgn(t.holdersChg1, 2)}%（集保 ${td.prevDate} → ${td.date}）`, hot: 1 });
  }
  for (const k of store.list('margin/days').slice(-10)) {
    const day = store.get(k); if (!day) continue;
    for (const src of [day.twse, day.tpex]) for (const [code, m] of Object.entries(src?.stocks || {})) {
      if (!info.has(code) || m.balance == null || !m.prev) continue;
      const diff = m.balance - m.prev, p = diff / m.prev * 100;
      if (diff >= 2000 && p >= 30) push({ d: day.date, t: '21:00', c: code, k: 'chip', h: `融資單日增加 ${diff.toLocaleString('zh-TW')} 張（${sgn(p)}%）`, x: `融資餘額 ${m.balance.toLocaleString('zh-TW')} 張`, hot: 1 });
    }
  }

  // 6b) 三大法人：投信連續買超滿 3 天（期間合計 ≥ 1,000 張）或滿 10 天；外資單日買賣超 ≥ 3,000 張且占成交量 ≥ 30%
  {
    const days = store.list('tw/inst').slice(-25).map(k => store.get(k)).filter(Boolean);
    const run = new Map(); // code -> [連續天數, 合計]
    days.forEach((day, i) => {
      const recent = i >= days.length - 10;
      const vol = recent ? instVolume(day.d) : null;
      for (const src of [day.tse, day.otc]) for (const [code, [f, t]] of Object.entries(src || {})) {
        if (!info.has(code)) continue;
        const [n, sum] = run.get(code) || [0, 0];
        const nn = t > 0 ? (n > 0 ? n + 1 : 1) : 0, ns = t > 0 ? (n > 0 ? sum + t : t) : 0;
        run.set(code, [nn, ns]);
        if (!recent) continue;
        if ((nn === 3 && ns >= 1000) || nn === 10) push({ d: day.d, t: '16:30', c: code, k: 'chip', h: `投信連續買超 ${nn} 天，合計 ${ns.toLocaleString('zh-TW')} 張`, x: `今日投信買超 ${t.toLocaleString('zh-TW')} 張；外資 ${sgn0(f)} 張`, hot: ns >= 2000 || nn === 10 ? 1 : 0 });
        const v = vol(code);
        if (v && Math.abs(f) >= 3000 && Math.abs(f) / v >= 0.3) push({ d: day.d, t: '16:30', c: code, k: 'chip', h: `外資${f > 0 ? '買超' : '賣超'} ${Math.abs(f).toLocaleString('zh-TW')} 張，占成交量 ${Math.round(Math.abs(f) / v * 100)}%`, x: `投信 ${sgn0(t)} 張；成交量 ${Math.round(v).toLocaleString('zh-TW')} 張`, hot: Math.abs(f) / v >= 0.4 || Math.abs(f) >= 10000 ? 1 : 0 });
      }
    });
  }

  // 6c) 股利：上市公司董事會決議（擬議）配息，依董事會日期
  for (const [code, list] of Object.entries(store.get('tw/dividends', {}))) {
    if (!info.has(code)) continue;
    for (const e of list) {
      if (!e.board || (!e.cash && !e.stock)) continue;
      push({ d: e.board, t: null, c: code, k: 'div', h: `${e.y} 年${e.p === '年度' ? '度' : e.p}股利：現金 ${e.cash} 元${e.stock ? `、股票 ${e.stock} 元` : ''}`, x: e.prog, hot: 1 });
    }
  }

  // 6) 族群輪動：5 日相對強弱轉為領先、或名次大幅上升／下滑
  const v = rotation?.views?.['all-5'];
  // 只取名次變動最大的前 5 名上升、前 5 名下滑（變動至少 8 名），避免大盤急跌時每個族群都出現
  const movers = v ? v.sectors.filter(s => s.rankChange != null && s.relPast != null && Math.abs(s.rankChange) >= 8) : [];
  const picked = [...movers.filter(s => s.rankChange > 0).sort((a, b) => b.rankChange - a.rankChange).slice(0, 5), ...movers.filter(s => s.rankChange < 0).sort((a, b) => a.rankChange - b.rankChange).slice(0, 5)];
  for (const s of picked) {
    const turned = s.relPast < 0 && s.rel >= 0, faded = s.relPast >= 0 && s.rel < 0;
    push({ d: v.date, t: '14:30', c: null, sector: s.name, k: 'sector', h: `${s.name}${turned ? '轉為領先大盤' : faded ? '轉為落後大盤' : s.rankChange > 0 ? '名次大幅上升' : '名次大幅下滑'}：族群排名 ${s.rankPast} → ${s.rank}`, x: `5 日相對大盤 ${sgn(s.relPast, 2)} → ${sgn(s.rel, 2)} 個百分點；上漲 ${s.up}/${s.members} 檔`, hot: 1 });
  }

  ev.sort((a, b) => (b.d + (b.t || '00:00')).localeCompare(a.d + (a.t || '00:00')));
  const names = Object.fromEntries([...info.values()].map(s => [s.code, [s.name, s.industry, s.market]]));
  return {
    generatedAt: new Date().toISOString(), from: start, to: end, count: ev.length, events: ev, names,
    kinds: { ann: '重大訊息', rev: '月營收', fin: '財報', div: '股利', chip: '籌碼', tech: '技術面', sector: '族群' },
    basis: '動態由程式依官方資料自動產生，不代表投資建議。重大訊息、月營收、財報來自證交所／櫃買中心／公開資訊觀測站；籌碼來自集保結算所、三大法人買賣超與融資餘額；技術面依每日官方收盤（成交量 ≥ 500 張）；族群依本站族群輪動計算。',
    status: { announce: store.status('tw-announce'), financials: store.status('tw-financials') },
  };
}

module.exports = { parseAnnouncements, updateAnnouncements, parseFinancials, parseBalance, updateFinancials, finFor, finHistory, finLatestAll, build, KEEP_DAYS };
