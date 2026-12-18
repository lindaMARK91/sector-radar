'use strict';
// 盤中強勢股 Telegram 摘要：台股交易日 09:30、10:30（台北時間）各送一次到自己的 Telegram。
// 在「更新網站」Actions 盤中接力裡執行：每次跑都檢查是否到了該送的時段、今天是否已送過。
// 用法：node scripts/telegram-digest.js           依時段判斷，到期才送
//       node scripts/telegram-digest.js --test    立刻送一則測試（標題加「測試」）
//       node scripts/telegram-digest.js --dry     只印出訊息，不送
// 需要環境變數 TELEGRAM_BOT_TOKEN、TELEGRAM_CHAT_ID（放在 GitHub repo secrets）；SITE_URL 可選。
const store = require('../lib/store');
const tw = require('../sources/tw');
const jp = require('../sources/jp');
const Radar = require('../public/radar-core.js');

const SLOTS = ['09:30', '10:30']; // 台北時間
const GRACE_MIN = 30;             // 排程延遲時，時段後 30 分鐘內仍補送
const RULE = { minChange: 3, minVolRatio5: 1.5, minAvgVol5TW: 500000, minAvgVol5JP: 100000, minSectorCount: 5 };

const avg = a => { const v = a.filter(x => x != null && Number.isFinite(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const f1 = v => (v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(2) + '%');
const fx = v => (v == null ? '—' : v.toFixed(2) + 'x');
const fpct = v => (v == null ? '—' : Math.round(v * 100) + '%');
const toMin = hm => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
const twTime = iso => (iso ? new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '—');

// 每檔加上「近 5 日均量」與「量比（對 5 日均量，盤中依經過時間線性換算）」
function withVol5(rows, avg5, fraction, live) {
  return rows.map(r => {
    const a5 = avg5.get(r.code) ?? null;
    const vr5 = r.volume != null && a5 ? r.volume / (live ? fraction : 1) / a5 : null;
    return { ...r, avgVol5: a5, volRatio5: vr5 };
  });
}

function sectorStats(rows) {
  const by = new Map();
  for (const r of rows) { if (!by.has(r.sector)) by.set(r.sector, []); by.get(r.sector).push(r); }
  return [...by.entries()].map(([name, m]) => {
    const d = m.filter(x => x.dayChange != null);
    return { name, count: m.length, dataCount: d.length, average: avg(d.map(x => x.dayChange)), upRatio: d.length ? d.filter(x => x.dayChange > 0).length / d.length : null, volRatio5: avg(m.map(x => x.volRatio5)), members: m.slice().sort((a, b) => (b.dayChange ?? -1e9) - (a.dayChange ?? -1e9)) };
  }).filter(s => s.dataCount >= RULE.minSectorCount && s.average != null).sort((a, b) => b.average - a.average);
}

function buildTW(now) {
  const uni = store.get('tw/universe'); const yl = store.get('tw/live');
  // 有 15 分鐘內的永豐即時快照就用它（指數仍取 Yahoo），否則用 Yahoo 延遲報價
  const sj = store.get('tw/sj-live');
  const live = sj?.fetchedAt && now - new Date(sj.fetchedAt) < 15 * 60000 && sj.quotes?.length > 1000 ? { ...sj, indices: yl?.indices } : yl;
  if (!uni || !live) return null;
  const hist = tw.loadHistory(66);
  const liveDate = Radar.localParts('TW', new Date(live.sourceTime)).date;
  // 盤中時若歷史已含今日（不應發生），排除今日再算均量
  const past = hist.filter(d => d.date < liveDate);
  const daily = tw.computeDaily(uni, past).map(s => ({ ...s, sector: s.industry }));
  const avg5 = new Map(uni.stocks.map(s => [s.code, avg(past.slice(-5).map(d => (d.tse[s.code] || d.otc[s.code])?.volume))]));
  const fraction = Radar.sessionFraction('TW', new Date(live.sourceTime)); // 以報價時間換算，避免延遲造成量比偏低
  const rows = withVol5(Radar.buildRows(daily, live.quotes, { fraction, live: true }), avg5, fraction, true);
  const priced = rows.filter(r => r.dayChange != null);
  const liquid = rows.filter(r => r.avgVol5 != null && r.avgVol5 >= RULE.minAvgVol5TW && r.dayChange != null);
  const strong = liquid.filter(r => r.dayChange >= RULE.minChange && r.volRatio5 != null && r.volRatio5 >= RULE.minVolRatio5).sort((a, b) => b.dayChange - a.dayChange);
  return { live, liveDate, rows, up: priced.filter(r => r.dayChange > 0).length, down: priced.filter(r => r.dayChange < 0).length, priced: priced.length, sectors: sectorStats(rows), strong, liquid };
}

function buildJP() {
  const uni = store.get('jp/universe'); const live = store.get('jp/live'); const hist = store.get('jp/history');
  if (!uni || !live || !hist) return null;
  const liveDate = Radar.localParts('JP', new Date(live.sourceTime)).date;
  const daily = jp.computeDaily(uni, hist, { todayIso: liveDate });
  const avg5 = new Map(uni.stocks.map(s => [s.code, avg((hist.stocks?.[s.code] || []).filter(b => new Date(b[0]).toISOString().slice(0, 10) < liveDate).slice(-5).map(b => b[2]))]));
  const at = new Date(live.sourceTime);
  const open = Radar.isOpen('JP', at);
  const fraction = Radar.sessionFraction('JP', at);
  const rows = withVol5(Radar.buildRows(daily, live.quotes, { fraction: open ? fraction : 1, live: true }), avg5, open ? fraction : 1, true);
  return { live, sectors: sectorStats(rows) };
}

// 盤中只講「突發」：族群急拉、漲跌停、爆量、盤中翻紅翻黑；沒事就不列
const ANOM = { sectorAvg: 2.5, sectorVol: 1.5, burstChange: 5, burstVol: 3, crash: -5, crashVol: 2, swing: 5, maxList: 4 };
const nm = r => `${r.name}${f1(r.dayChange)}`;

function compose({ test, slot, now }) {
  const T = buildTW(now); const J = buildJP();
  if (!T) throw new Error('台股盤中資料尚未就緒');
  const site = process.env.SITE_URL || `https://${(process.env.GITHUB_REPOSITORY_OWNER || 'lindamark91').toLowerCase()}.github.io/sector-radar/`;
  const q = new Map(T.live.quotes.map(x => [x.code, x]));
  const L = T.liquid; // 近 5 日均量夠的個股，避免冷門股雜訊
  const idx = T.live.indices?.tse;
  const out = [];
  out.push(`${test ? '【測試】' : ''}⚡盤中異動 ${slot || twTime(now.toISOString()).slice(-5)}｜加權 ${idx ? f1(idx.change) : '—'}｜漲${T.up} 跌${T.down}`);

  const mkt = avg(T.rows.map(r => r.dayChange)) ?? 0;
  // 族群急拉：平均 ≥2.5%，且明顯強過大盤（多 1 個百分點）或放量 1.5 倍
  const hot = T.sectors.filter(s => s.average >= ANOM.sectorAvg && (s.average - mkt >= 1 || (s.volRatio5 ?? 0) >= ANOM.sectorVol)).slice(0, 3);
  const cold = T.sectors.filter(s => s.average <= -ANOM.sectorAvg).slice(-2).reverse();
  if (hot.length || cold.length) {
    out.push('', '🔥族群急動');
    for (const s of hot) out.push(`・${s.name} ${f1(s.average)}，量${fx(s.volRatio5)}：${s.members.filter(m => (m.avgVol5 ?? 0) >= RULE.minAvgVol5TW).slice(0, 3).map(m => m.name).join('、')}`);
    for (const s of cold) out.push(`・${s.name} ${f1(s.average)}（重挫）`);
  }

  const lu = L.filter(r => r.dayChange >= 9.5).sort((a, b) => (b.volRatio5 ?? 0) - (a.volRatio5 ?? 0));
  const ld = L.filter(r => r.dayChange <= -9.5);
  if (lu.length || ld.length) {
    out.push('', `🚀漲停 ${lu.length} 檔${ld.length ? `｜跌停 ${ld.length} 檔` : ''}`);
    if (lu.length) out.push(`・${lu.slice(0, 5).map(r => `${r.name}(${r.code})`).join('、')}${lu.length > 5 ? ' 等' : ''}`);
    if (ld.length) out.push(`・跌停：${ld.slice(0, 3).map(r => `${r.name}(${r.code})`).join('、')}`);
  }

  const burst = L.filter(r => r.dayChange >= ANOM.burstChange && r.dayChange < 9.5 && (r.volRatio5 ?? 0) >= ANOM.burstVol).sort((a, b) => b.volRatio5 - a.volRatio5).slice(0, ANOM.maxList);
  const crash = L.filter(r => r.dayChange <= ANOM.crash && r.dayChange > -9.5 && (r.volRatio5 ?? 0) >= ANOM.crashVol).sort((a, b) => a.dayChange - b.dayChange).slice(0, 3);
  if (burst.length || crash.length) {
    out.push('', '📈爆量異動');
    for (const r of burst) out.push(`・${r.code} ${r.name} ${f1(r.dayChange)} 量${fx(r.volRatio5)}`);
    for (const r of crash) out.push(`・${r.code} ${r.name} ${f1(r.dayChange)} 量${fx(r.volRatio5)}（爆量重挫）`);
  }

  // 盤中翻轉：曾漲 ≥5% 後翻黑、曾跌 ≥5% 後翻紅
  const flips = [];
  for (const r of L) {
    const x = q.get(r.code); if (!x?.previousClose || x.high == null || x.low == null) continue;
    const hi = (x.high / x.previousClose - 1) * 100, lo = (x.low / x.previousClose - 1) * 100;
    if (hi >= ANOM.swing && r.dayChange <= 0) flips.push({ r, t: `開高翻黑（最高${f1(hi)}→${f1(r.dayChange)}）`, k: hi - r.dayChange });
    else if (lo <= -ANOM.swing && r.dayChange >= 0) flips.push({ r, t: `急跌翻紅（最低${f1(lo)}→${f1(r.dayChange)}）`, k: r.dayChange - lo });
  }
  if (flips.length) {
    out.push('', '🔄盤中翻轉');
    for (const f of flips.sort((a, b) => b.k - a.k).slice(0, 3)) out.push(`・${f.r.code} ${f.r.name} ${f.t}`);
  }

  if (out.length === 1) out.push('', '目前沒有明顯異動。');
  if (J?.sectors.length) {
    // 日股前 3 強族群，各附一檔代表股：上漲成員中今日成交金額最大者
    const rep = s => s.members.filter(m => m.dayChange > 0 && m.volume != null && m.price != null).sort((a, b) => b.volume * b.price - a.volume * a.price)[0];
    out.push('', '🇯🇵日股強勢族群');
    for (const s of J.sectors.slice(0, 3)) { const r = rep(s); out.push(`・${s.name} ${f1(s.average)}${r ? `（${r.code} ${r.name.replace(/[\s　]+/g, '')} ${f1(r.dayChange)}）` : ''}`); }
  }
  out.push('', `報價 ${twTime(T.live.sourceTime).slice(-5)}（${T.live.delayMinutes === 0 ? '永豐即時' : `延遲約${T.live.delayMinutes ?? '—'}分`}）｜量比＝對近5日均量｜只看5日均量≥${RULE.minAvgVol5TW / 1000}張`);
  out.push(site);
  out.push('本信為自動整理，非投資建議');
  return out.join('\n');
}

async function send(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) throw new Error('缺少 TELEGRAM_BOT_TOKEN 或 TELEGRAM_CHAT_ID');
  // Telegram 單則上限 4096 字，超過就依行切段
  const parts = []; let cur = '';
  for (const line of text.split('\n')) { if ((cur + line).length > 3900) { parts.push(cur); cur = ''; } cur += line + '\n'; }
  if (cur.trim()) parts.push(cur);
  for (const p of parts) {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: p, disable_web_page_preview: true }) });
    const j = await res.json().catch(() => ({}));
    if (!j.ok) throw new Error(`Telegram 回應錯誤：${j.description || res.status}`);
  }
}

// 現在是否到了某個時段、且今天還沒送
function dueSlot(now, sent) {
  const p = Radar.localParts('TW', now);
  if (p.weekend) return null;
  for (const s of SLOTS.slice().reverse()) {
    const m = toMin(s);
    if (p.minutes >= m && p.minutes < m + GRACE_MIN && !sent.includes(`${p.date} ${s}`)) return { slot: s, key: `${p.date} ${s}`, date: p.date };
  }
  return null;
}

(async () => {
  const args = process.argv.slice(2);
  const test = args.includes('--test') || /telegram-test/.test(process.env.FORCE_JOB || '');
  const dry = args.includes('--dry');
  const now = new Date();
  if (args.includes('--due')) { // 給 workflow 判斷要不要先抓永豐快照：到期回 0，否則回 3
    const d = dueSlot(now, store.get('notify/telegram-sent', []));
    console.log(d ? `時段 ${d.slot} 到期` : '不在通知時段');
    process.exitCode = d ? 0 : 3; return;
  }
  if (test || dry) { const t = compose({ test: true, now }); if (dry) console.log(t); else { await send(t); console.log('已送出測試訊息'); } return; }
  if (!process.env.TELEGRAM_BOT_TOKEN) { console.log('未設定 TELEGRAM_BOT_TOKEN，略過'); return; }
  const sent = store.get('notify/telegram-sent', []);
  const due = dueSlot(now, sent);
  if (!due) { console.log('不在通知時段或已送過'); return; }
  // 只在台股交易日送：最新盤中報價必須是今天的
  const live = store.get('tw/live');
  if (!live?.sourceTime || Radar.localParts('TW', new Date(live.sourceTime)).date !== due.date) { console.log('今天沒有台股盤中報價（非交易日或資料未更新），略過'); return; }
  await send(compose({ slot: due.slot, now }));
  store.set('notify/telegram-sent', [due.key, ...sent].slice(0, 60));
  console.log('已送出', due.key);
})().catch(e => { console.error('Telegram 摘要失敗：', e.message); process.exitCode = 1; });
