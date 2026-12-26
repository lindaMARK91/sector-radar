// 波段選股：檢核規則、評級、倉位計算、Prompt 組裝、匯入驗證（純函式）
// 瀏覽器與測試共用；市場特徵由 sources/swing.js 產生
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SwingCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';
const MARKETS = {
  TW: { name: '台股', currency: 'TWD', lot: 1, unit: '1 張＝1,000 股，可買零股', index: 'twii' },
  JP: { name: '日股', currency: 'JPY', lot: 100, unit: '以 100 股為 1 單元', index: 'n225' },
  US: { name: '美股', currency: 'USD', lot: 1, unit: '最少 1 股', index: 'spx' },
};
const STATUS = { watching: '觀察中', ready: '待買進', holding: '已持有', closed: '已結案' };
const TRENDS = {
  bull: { name: '多頭', advice: '可照計畫進場', risk: '單筆風險照原設定' },
  range: { name: '盤整', advice: '只做 A 級', risk: '建議單筆風險減半' },
  weak: { name: '轉弱', advice: '只觀察，不開新倉', risk: '先把劇本寫好，等大盤站回季線' },
};
const COMMON = [
  ['trend', '趨勢多頭', '股價 > 20MA > 60MA，而且季線上揚'],
  ['strength', '相對強度勝大盤', '20 日與 60 日漲幅都勝過大盤指數'],
  ['sector', '族群連動', '族群 20 日漲幅中位數排前三分之一，且至少 2 檔同步轉強'],
  ['entry', '進場位階佳', '剛帶量突破 20 日高，或在季線上量縮回到 10／20MA 附近；月線乖離都要小於 15%'],
  ['earnings', '業績底氣', '最新營收或獲利年增為正，毛利率、營益率穩健'],
  ['catalyst', '有催化劑且無重大利空', '未來 1～2 季有明確催化劑，沒有重大利空或爆量長黑'],
];
const SPECIFIC = {
  TW: [
    ['twRevenue', '月營收成長或創高', '最新月營收年增為正，或創近 36 個月新高'],
    ['twTrust', '投信偏多且持股未過熱', '投信近 5 日買超或剛開始買；投信持股比率沒有資料，要自己確認'],
    ['twChips', '籌碼乾淨', '沒有隔日沖、融資暴增，或連日當沖超過 60%'],
    ['twHolders', '大戶持股偏多', '千張大戶持股比率比前一週增加'],
  ],
  JP: [
    ['jpEarnings', '決算成長或業績上修', '最新決算成長，或公布「業績上方修正」'],
    ['jpReturn', '庫藏股、增配或 PBR 改革', '有自社株買い、增配或改善 PBR 的具體措施'],
    ['jpMargin', '信用倍率健康', '信用倍率小於 5 倍'],
    ['jpFx', '順應日圓匯率', '日圓走勢對公司有利，或公司有抗匯率能力'],
  ],
  US: [
    ['usBeat', '財報優於預期或上修財測', '上季 EPS 與營收都優於預期，或上修財測'],
    ['usEarningsDate', '5 個交易日內沒有財報', '下次財報在 5 個交易日之後；填入日期會自動判斷'],
    ['usVolume', '量價結構漂亮', '近 20 日上漲日均量大於下跌日均量'],
    ['usEtf', '板塊 ETF 同處多頭', '所屬板塊 ETF 符合股價 > 20MA > 60MA，而且季線上揚'],
  ],
};
const checksOf = m => [...COMMON, ...SPECIFIC[m]].map(([id, name, rule]) => ({ id, name, rule }));

const has = x => x != null && Number.isFinite(x);
const f = (n, d = 1) => (has(n) ? n.toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
const s = (n, d = 1, u = '%') => (has(n) ? (n > 0 ? '+' : '') + f(n, d) + u : '—');
const bias = (a, b) => (has(a) && b ? (a / b - 1) * 100 : null);

// 大盤與 ETF 共用：多頭、盤整、轉弱；均線不足時回傳 null
function trendOf(x) {
  if (!x || !has(x.p) || !has(x.m20) || !has(x.m60) || !has(x.m60p)) return null;
  if (x.p < x.m60) return 'weak';
  return x.p > x.m20 && x.m20 > x.m60 && x.m60 > x.m60p ? 'bull' : 'range';
}
// 填入的財報日距今幾個交易日（只排除週末，不含假日）
function tradingDaysUntil(date, today) {
  const a = Date.parse(today + 'T00:00:00Z'), b = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  let n = 0; for (let t = a + 864e5; t <= b; t += 864e5) if (![0, 6].includes(new Date(t).getUTCDay())) n++;
  return n;
}

// 由公開特徵推出每一項的建議：{ value: true|false|null, evidence, asOf }。null＝待確認
function evaluate(market, x, data, extra = {}, today = '') {
  const out = Object.fromEntries(checksOf(market).map(c => [c.id, { value: null, evidence: '', asOf: null }]));
  const set = (id, value, evidence, asOf = x?.d || null) => { out[id] = { value, evidence, asOf }; };
  if (market === 'US' && extra.nextEarnings) {
    const n = tradingDaysUntil(extra.nextEarnings, today);
    if (n == null) set('usEarningsDate', null, '財報日已過，請更新日期', today); else set('usEarningsDate', n > 5, `距離財報 ${n} 個交易日（未扣假日）`, today);
  }
  if (market === 'JP' && has(extra.marginRatio) && extra.marginRatio >= 0) set('jpMargin', extra.marginRatio < 5, `信用倍率 ${f(extra.marginRatio, 2)} 倍（自行填入）`, today);
  const fx = data?.index?.find(i => i.id === 'usdjpy');
  if (market === 'JP' && fx && has(fx.r20)) set('jpFx', null, `美元兌日圓 ${f(fx.p, 2)}，20 日 ${s(fx.r20)}（日圓${fx.r20 > 0 ? '貶值' : '升值'}）`, fx.d);
  if (!x) return out;

  const ix = data.index.find(i => i.id === MARKETS[market].index);
  if ([x.p, x.m20, x.m60, x.m60p].every(has)) set('trend', trendOf(x) === 'bull', `股價 ${f(x.p, 2)}、20MA ${f(x.m20, 2)}、60MA ${f(x.m60, 2)}，季線${x.m60 > x.m60p ? '上揚' : '未上揚'}`);
  if (ix && [x.r20, x.r60, ix.r20, ix.r60].every(has)) set('strength', x.r20 > ix.r20 && x.r60 > ix.r60, `20 日 ${s(x.r20)}（${ix.name} ${s(ix.r20)}）、60 日 ${s(x.r60)}（${ix.name} ${s(ix.r60)}）`);
  const g = data.sectors?.[x.s];
  if (g && has(g.rank)) set('sector', g.rank <= Math.ceil(g.of / 3) && g.strong >= 2, `${x.s} 排名 ${g.rank}／${g.of}，中位數 ${s(g.r20)}，${g.strong} 檔轉強`);
  const b20 = bias(x.p, x.m20), b10 = bias(x.p, x.m10);
  if ([b20, b10, x.m60, x.vr5].every(has)) {
    const broke = has(x.bo) && x.p >= x.bo, near = x.p > x.m60 && x.vr5 < 1 && (Math.abs(b10) <= 3 || Math.abs(b20) <= 3);
    set('entry', b20 < 15 && (broke || near), `月線乖離 ${s(b20)}；${broke ? '近 3 日帶量突破 20 日高' : near ? '量縮回到 10／20MA 附近' : '沒有帶量突破，也不在量縮回測位置'}`);
  }
  if (x.dump) out.catalyst = { value: null, evidence: `注意：${x.dump} 爆量下跌`, asOf: x.d };
  if (market === 'TW') {
    if (x.rs) out.catalyst = { value: null, evidence: [`注意：${x.rs}`, out.catalyst.evidence].filter(Boolean).join('；'), asOf: x.d };
    const fin = [];
    if (has(x.yoy)) fin.push(`${x.rm} 營收年增 ${s(x.yoy)}`);
    if (has(x.op)) fin.push(`${x.fq} 營益年增 ${Math.abs(x.op) > 999 ? (x.op > 0 ? '逾 +999%' : '逾 −999%') : s(x.op, 0)}`);
    if (has(x.gm)) fin.push(`毛利率較去年同季 ${s(x.gm, 1, ' 點')}`);
    if (fin.length) {
      const bad = (has(x.yoy) && x.yoy <= 0) || (has(x.op) && x.op <= 0) || (has(x.gm) && x.gm < -2);
      set('earnings', bad ? false : has(x.yoy) && has(x.op) ? true : null, fin.join('、'), x.fq || x.rm);
    }
    if (has(x.yoy)) set('twRevenue', x.yoy > 0 || !!x.hi, `${x.rm} 年增 ${s(x.yoy)}${x.hi ? '，創近 36 個月新高' : ''}`, x.rm);
    if (has(x.t5)) set('twTrust', x.t5 > 0 ? null : false, `投信近 5 日 ${s(x.t5, 0, ' 張')}${x.ts > 0 ? `，連買 ${x.ts} 日${x.ts <= 3 ? '（剛開始買）' : ''}` : ''}${x.t5 > 0 ? '；持股是否過熱請自行確認' : ''}`, data.dates?.inst);
    if (has(x.mg)) set('twChips', x.mg > 20 ? false : null, `融資近 5 日 ${s(x.mg)}${x.mg > 20 ? '，增加過快' : '；當沖與隔日沖請自行確認'}`, data.dates?.margin);
    if (has(x.bc)) set('twHolders', x.bc > 0, `千張大戶 ${f(x.bp, 2)}%，較前一週 ${s(x.bc, 2, ' 點')}`, data.dates?.tdcc);
  }
  if (market !== 'TW' && x.fin) {
    const F = x.fin, m = { rev: ['營收'], op: ['營益'], ni: ['淨利'] }, parts = [];
    let ok = true;
    for (const k of ['rev', 'op', 'ni']) if (F[k]) { const [a, b] = F[k], good = a > 0 && a > b; if (!good) ok = false; parts.push(`${m[k][0]}${a <= 0 ? '虧損' : b <= 0 ? '轉盈' : `年增 ${a / b > 10.99 ? '逾 +999%' : s((a / b - 1) * 100, 0)}`}`); }
    if (F.rev && F.gp && F.rev[0] > 0 && F.rev[1] > 0) { const d = (F.gp[0] / F.rev[0] - F.gp[1] / F.rev[1]) * 100; if (d < -2) ok = false; parts.push(`毛利率 ${s(d, 1, ' 點')}`); }
    set('earnings', ok, `${F.d.slice(0, 7)} 季：${parts.join('、')}`, F.d);
    if (market === 'JP') set('jpEarnings', ok ? true : null, `${F.d.slice(0, 7)} 季：${parts.join('、')}${ok ? '' : '；是否上修請自行確認'}`, F.d);
  }
  if (market === 'US') {
    if (has(x.uv)) set('usVolume', x.uv > 1, `上漲日均量是下跌日的 ${f(x.uv, 2)} 倍`);
    const e = data.etfs?.[x.s], t = trendOf(e);
    if (t) set('usEtf', t === 'bull', `${e.name}：${TRENDS[t].name}，股價 ${f(e.p, 2)}、20MA ${f(e.m20, 2)}、60MA ${f(e.m60, 2)}`, e.d);
  }
  return out;
}

// 系統篩選：先過門檻，再依自動檢核的符合數排序。待確認的項目不算分，也不會當成通過
const SCREEN = { size: 20, maxPerSector: 5, minTurnover: { TW: 3e7, JP: 3e8, US: 2e7 } };
const byStrength = (a, b) => (b.x.r60 ?? 0) - (a.x.r60 ?? 0) || a.code.localeCompare(b.code);
// 門檻：成交金額足夠、趨勢多頭、強於大盤、近 5 日沒有爆量下跌、不是處置或變更交易股
function eligible(market, data) {
  const out = [];
  for (const [code, x] of Object.entries(data.stocks || {})) {
    if (!(x.tv >= SCREEN.minTurnover[market]) || x.dump || x.rs || trendOf(x) !== 'bull') continue;
    const checks = evaluate(market, x, data); if (checks.strength.value !== true) continue;
    out.push({ code, x, checks });
  }
  return out.sort(byStrength);
}
function screen(market, data) {
  const all = eligible(market, data).map(r => ({ ...r, ...score(market, r.checks), ready: r.checks.entry.value === true, hot: bias(r.x.p, r.x.m20) >= 15 }));
  all.sort((a, b) => b.score - a.score || b.ready - a.ready || byStrength(a, b));
  const n = {}, rows = [];
  for (const r of all) { if (rows.length >= SCREEN.size) break; if ((n[r.x.s] || 0) >= SCREEN.maxPerSector) continue; n[r.x.s] = (n[r.x.s] || 0) + 1; rows.push(r); }
  return { rows, passed: all.length, total: Object.keys(data.stocks || {}).length };
}

const gradeOf = n => (n >= 8 ? 'A' : n >= 6 ? 'B' : 'C');
const GRADES = { A: '準備劇本', B: '觀察等拉回', C: '剔除' };
function score(market, checks = {}) {
  const v = checksOf(market).map(c => checks[c.id]?.value ?? null);
  const n = v.filter(x => x === true).length, pending = v.filter(x => x === null).length;
  return { score: n, pending, max: n + pending, grade: gradeOf(n) };
}
// 重新帶入自動資料時，保留使用者自己改過的項目
function mergeChecks(market, old = {}, auto = {}) {
  return Object.fromEntries(checksOf(market).map(c => {
    const o = old[c.id], a = auto[c.id] || { value: null, evidence: '', asOf: null };
    return [c.id, o?.by === 'user' ? { ...a, value: o.value ?? null, by: 'user' } : { ...a, by: 'auto' }];
  }));
}

// 倉位：只支援做多；股數以風險金額與總資金兩個上限取小，無條件捨去到交易單位
function position(market, { funds, riskPct = 1.5, entry, stop, target } = {}) {
  const lot = MARKETS[market].lot, r = { errors: [], warnings: [] };
  const pos = x => has(x) && x > 0;
  if (pos(entry) && pos(stop)) {
    if (stop >= entry) r.errors.push('停損價必須低於進場價');
    else { r.stopPct = (1 - stop / entry) * 100; if (r.stopPct > 10 + 1e-9) r.warnings.push('停損幅度超過 10%'); }
  }
  if (pos(entry) && pos(target) && target <= entry) r.errors.push('目標價必須高於進場價');
  if (r.errors.length || r.stopPct == null) return r;
  if (pos(target)) { r.rr = (target - entry) / (entry - stop); r.lowRr = r.rr < 2 - 1e-9; }
  if (has(riskPct) && (riskPct <= 0 || riskPct > 100)) { r.errors.push('單筆最大風險要在 0～100% 之間'); return r; }
  if (!pos(funds) || !pos(riskPct)) return r;
  r.riskMoney = funds * riskPct / 100;
  const units = v => Math.floor(v / lot + 1e-9) * lot;
  const byRisk = units(r.riskMoney / (entry - stop)), byFunds = units(funds / entry);
  r.shares = Math.min(byRisk, byFunds); r.capped = byFunds < byRisk;
  r.amount = r.shares * entry; r.loss = r.shares * (entry - stop); r.fundsPct = r.amount / funds * 100;
  if (!r.shares) r.warnings.push(byFunds === 0 ? `總資金不足以買進最小單位 ${lot} 股` : `買最小單位 ${lot} 股就會超過單筆風險上限`);
  return r;
}
function sharesText(market, n) {
  if (!has(n)) return '—';
  if (market === 'TW') { const a = Math.floor(n / 1000), b = n % 1000; return a ? `${f(a, 0)} 張${b ? ` ${b} 股` : ''}` : `${b} 股（零股）`; }
  return market === 'JP' ? `${f(n, 0)} 股（${f(n / 100, 0)} 單元）` : `${f(n, 0)} 股`;
}

// AI 健檢 Prompt：不含總資金、建議股數與持有狀態
function buildPrompt(items, { date, trends = {} } = {}) {
  const ms = [...new Set(items.map(i => i.market))];
  const spec = m => `### ${MARKETS[m].name}\n大盤狀態（${date}）：${trends[m] ? TRENDS[trends[m]].name : '待確認'}\n${checksOf(m).map((c, i) => `${i + 1}. ${c.name}：${c.rule}`).join('\n')}`;
  const one = (it, i) => {
    const r = score(it.market, it.checks), p = position(it.market, it.plan || {});
    const lines = checksOf(it.market).map(c => { const k = it.checks?.[c.id] || {}; return `- [${k.value === true ? '符合' : k.value === false ? '不符合' : '待確認'}] ${c.name}${k.evidence ? `：${k.evidence}${k.asOf ? `（資料 ${k.asOf}）` : ''}` : ''}${k.by === 'user' ? '（我自行判斷）' : ''}`; });
    const plan = has(it.plan?.entry) ? `\n劇本：進場 ${it.plan.entry}、停損 ${it.plan.stop ?? '未定'}、目標 ${it.plan.target ?? '未定'}${has(p.stopPct) ? `，停損幅度 ${f(p.stopPct)}%` : ''}${has(p.rr) ? `，R:R ${f(p.rr, 2)}` : ''}` : '';
    return `### ${i + 1}. ${it.code} ${it.name || ''}（${MARKETS[it.market].name}${it.sector ? `，${it.sector}` : ''}）\n價格：${has(it.price) ? `${it.price} ${MARKETS[it.market].currency}${it.priceDate ? `（${it.priceDate}）` : ''}` : '待確認'}\n評分：${r.score}／10，${r.grade} 級${r.pending ? `，${r.pending} 項待確認` : ''}\n${lines.join('\n')}${plan}${it.note ? `\n我的備註：${it.note}` : ''}`;
  };
  return `你是熟悉台股、日股、美股的波段研究員。請針對下列 ${items.length} 檔標的做基本面與風險健檢，持有期間 3～6 個月，只考慮做多。

## 規則
- 嚴禁編造即時股價、財報數字、日期或新聞。查得到的資料請附來源與日期；查不到或不確定的一律寫「待確認」。
- 我提供的數字來自延遲報價與公開資料，請先指出和你查到的不一致之處。
- 把事實和推論分開寫。

## 波段規範（每項 1 分，8～10 分 A 級、6～7 分 B 級、5 分以下 C 級）
${ms.map(spec).join('\n\n')}

## 標的
${items.map(one).join('\n\n')}

## 請輸出
每檔依序寫：
1. 基本面重點：營收、獲利、毛利率趨勢與產業位置。
2. 未來 1～2 季的催化劑，以及預計發生時間。
3. 三個最大的風險，以及什麼情況代表看法錯了。
4. 逐項補上「待確認」的檢核，查不到就保留。
5. 我的評分和劇本有沒有不合理的地方。
最後用一張表比較全部標的：建議評級、最大風險、進場前要先確認的事。`;
}

// 匯入：只留下認得的欄位，格式不對的筆數另計
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
const numOr = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const day = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const iso = v => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : new Date(0).toISOString());
function cleanItem(x) {
  if (!x || typeof x !== 'object' || !Object.hasOwn(MARKETS, x.market)) return null;
  const code = str(x.code, 12).trim().toUpperCase(); if (!/^[A-Z0-9.\-]+$/.test(code)) return null;
  const checks = Object.fromEntries(checksOf(x.market).map(c => { const k = x.checks?.[c.id] || {}; return [c.id, { value: typeof k.value === 'boolean' ? k.value : null, by: k.by === 'user' ? 'user' : 'auto', evidence: str(k.evidence, 300), asOf: str(k.asOf, 10) || null }]; }));
  const r = score(x.market, checks), p = x.plan || {}, e = x.extra || {};
  return { id: /^[A-Za-z0-9.\-]{1,60}$/.test(x.id) ? x.id : newId(x.market, code), market: x.market, code, name: str(x.name, 60), sector: str(x.sector, 40), price: numOr(x.price), priceDate: day(x.priceDate), note: str(x.note, 500), checks, score: r.score, grade: r.grade,
    plan: { entry: numOr(p.entry), stop: numOr(p.stop), target: numOr(p.target), riskPct: numOr(p.riskPct) ?? 1.5 }, extra: { nextEarnings: day(e.nextEarnings), marginRatio: numOr(e.marginRatio) },
    status: Object.hasOwn(STATUS, x.status) ? x.status : 'watching', createdAt: iso(x.createdAt), updatedAt: iso(x.updatedAt) };
}
function newId(market, code) { return `${market}-${code}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`; }
function parseImport(text) {
  let d; try { d = JSON.parse(text); } catch { throw new Error('不是有效的 JSON 檔'); }
  if (!d || d.version !== 1 || !Array.isArray(d.items)) throw new Error('不是波段選股匯出的檔案');
  const items = new Map(); let skipped = 0;
  for (const x of d.items.slice(0, 2000)) { const c = cleanItem(x); if (c) items.set(c.id, c); else skipped++; }
  return { items: [...items.values()], skipped, funds: d.funds && typeof d.funds === 'object' ? cleanFunds(d.funds) : null };
}
const cleanFunds = x => ({ TW: numOr(x?.TW), JP: numOr(x?.JP), US: numOr(x?.US), riskPct: numOr(x?.riskPct) || 1.5 });
// 合併：同一筆留較新的；同一檔有兩筆未結案時也只留較新的
function mergeItems(a, b) {
  const by = new Map();
  for (const x of [...a, ...b]) { const o = by.get(x.id); if (!o || x.updatedAt > o.updatedAt) by.set(x.id, x); }
  const open = new Map(), out = [];
  for (const x of [...by.values()].sort((p, q) => q.updatedAt.localeCompare(p.updatedAt))) {
    const k = `${x.market}:${x.code}`;
    if (x.status !== 'closed') { if (open.has(k)) continue; open.set(k, 1); }
    out.push(x);
  }
  return out;
}

return { MARKETS, STATUS, TRENDS, GRADES, checksOf, trendOf, tradingDaysUntil, evaluate, SCREEN, eligible, screen, score, gradeOf, mergeChecks, position, sharesText, buildPrompt, cleanItem, cleanFunds, newId, parseImport, mergeItems };
});
