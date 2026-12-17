'use strict';
// 盤中強勢股 Telegram 摘要：台股交易日 10:00、11:20（台北時間）各送一次到自己的 Telegram。
// 在「更新網站」Actions 盤中接力裡執行：每次跑都檢查是否到了該送的時段、今天是否已送過。
// 用法：node scripts/telegram-digest.js           依時段判斷，到期才送
//       node scripts/telegram-digest.js --test    立刻送一則測試（標題加「測試」）
//       node scripts/telegram-digest.js --dry     只印出訊息，不送
// 需要環境變數 TELEGRAM_BOT_TOKEN、TELEGRAM_CHAT_ID（放在 GitHub repo secrets）；SITE_URL 可選。
const store = require('../lib/store');
const tw = require('../sources/tw');
const jp = require('../sources/jp');
const Radar = require('../public/radar-core.js');

const SLOTS = ['10:00', '11:20']; // 台北時間
const GRACE_MIN = 45;             // 排程延遲時，時段後 45 分鐘內仍補送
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
  const uni = store.get('tw/universe'); const live = store.get('tw/live');
  if (!uni || !live) return null;
  const hist = tw.loadHistory(66);
  const liveDate = Radar.localParts('TW', new Date(live.sourceTime)).date;
  // 盤中時若歷史已含今日（不應發生），排除今日再算均量
  const past = hist.filter(d => d.date < liveDate);
  const daily = tw.computeDaily(uni, past).map(s => ({ ...s, sector: s.industry }));
  const avg5 = new Map(uni.stocks.map(s => [s.code, avg(past.slice(-5).map(d => (d.tse[s.code] || d.otc[s.code])?.volume))]));
  const fraction = Radar.sessionFraction('TW', now);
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
  const open = Radar.isOpen('JP', new Date());
  const fraction = Radar.sessionFraction('JP', new Date());
  const rows = withVol5(Radar.buildRows(daily, live.quotes, { fraction: open ? fraction : 1, live: true }), avg5, open ? fraction : 1, true);
  return { live, sectors: sectorStats(rows) };
}

function note(r) {
  const n = [];
  if (r.dayChange >= 9.5) n.push('漲停');
  if (r.breakout20) n.push('突破20日高');
  if (r.volRatio5 >= 3) n.push('爆量');
  return n.join('、') || '—';
}

function compose({ test, slot, now }) {
  const T = buildTW(now); const J = buildJP();
  if (!T) throw new Error('台股盤中資料尚未就緒');
  const site = process.env.SITE_URL || `https://${(process.env.GITHUB_REPOSITORY_OWNER || 'lindamark91').toLowerCase()}.github.io/sector-radar/`;
  const nowTxt = twTime(now.toISOString());
  const idx = T.live.indices?.tse;
  const topSec = T.sectors.slice(0, 3);
  const L = [];
  L.push(`${test ? '【測試】' : ''}盤中強勢股摘要｜${T.liveDate} ${slot || nowTxt.slice(-5)}`);
  L.push('');
  L.push('▍三行重點');
  L.push(`1. 大盤：加權指數 ${idx ? f1(idx.change) : '—'}，上漲 ${T.up} 家／下跌 ${T.down} 家（共 ${T.priced} 檔）`);
  L.push(`2. 台股強勢族群：${topSec.map(s => `${s.name} ${f1(s.average)}`).join('、') || '—'}`);
  L.push(`3. 強勢股 ${T.strong.length} 檔符合條件${J?.sectors[0] ? `；日股領漲：${J.sectors.slice(0, 2).map(s => `${s.name} ${f1(s.average)}`).join('、')}` : ''}`);
  L.push('');
  L.push('▍台股族群排行（平均漲跌｜上漲家數比｜量比對5日均量）');
  T.sectors.slice(0, 8).forEach((s, i) => L.push(`${i + 1}. ${s.name}　${f1(s.average)}｜${fpct(s.upRatio)}｜${fx(s.volRatio5)}`));
  L.push('');
  const top = (T.strong.length ? T.strong : T.liquid.slice().sort((a, b) => b.dayChange - a.dayChange)).slice(0, 10);
  L.push(`▍台股強勢股 Top ${top.length}${T.strong.length ? '' : '（無個股符合量價條件，改列漲幅前段）'}`);
  L.push('代號 名稱｜族群｜漲跌｜量比｜備註');
  top.forEach((r, i) => L.push(`${i + 1}. ${r.code} ${r.name}｜${r.sector}｜${f1(r.dayChange)}｜${fx(r.volRatio5)}｜${note(r)}`));
  L.push('');
  if (J) {
    L.push('▍日股強勢族群（平均漲跌｜上漲家數比）＋代表股');
    J.sectors.slice(0, 5).forEach((s, i) => {
      const reps = s.members.filter(m => m.dayChange != null && (m.avgVol5 ?? 0) >= RULE.minAvgVol5JP).slice(0, 3).map(m => `${m.code} ${m.name} ${f1(m.dayChange)}`);
      L.push(`${i + 1}. ${s.name}　${f1(s.average)}｜${fpct(s.upRatio)}`);
      if (reps.length) L.push(`　代表：${reps.join('；')}`);
    });
  } else L.push('▍日股：資料尚未就緒');
  L.push('');
  L.push('▍篩選條件與資料時間');
  L.push(`強勢股：當日漲幅 ≥ ${RULE.minChange}%、量比（盤中依經過時間換算後對近 5 日均量）≥ ${RULE.minVolRatio5}x、近 5 日均量 ≥ ${RULE.minAvgVol5TW / 1000} 張；依漲幅排序`);
  L.push(`族群：上市櫃普通股依產業別分組，有報價成員 ≥ ${RULE.minSectorCount} 檔，依成員平均漲跌排序`);
  L.push(`台股報價時間 ${twTime(T.live.sourceTime)}（延遲約 ${T.live.delayMinutes ?? '—'} 分）${J ? `；日股 ${twTime(J.live.sourceTime)}（台北時間）` : ''}`);
  L.push('');
  L.push(`網站：${site}`);
  L.push('');
  L.push('本信為自動整理，非投資建議');
  return L.join('\n');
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
