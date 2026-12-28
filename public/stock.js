/* ---------- 個股查詢（類財報狗）：歷史資料由瀏覽器直接向 FinMind 開放資料讀取 ----------
   這支檔案在 app.js 之前載入；只在函式執行時才用到 app.js 的共用工具（$、esc、fmt、sgn、cls、api、Watch、openStock、DASH）。
   全部包在一個函式裡，只對外公開 StockPage。 */
(function () {
'use strict';
const FINMIND = 'https://api.finmindtrade.com/api/v4/data';
const SC = { ink: '#191919', ink2: '#666666', grid: '#e7e7e7', axis: '#c2c2c2' };
const CAT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647']; // 類別色，固定順序
// 河流圖：由便宜（藍）到昂貴（粉紅），仿財報狗的配色；股價線用紅色
const BANDC = ['#9ccdf2', '#bfe3f5', '#d6f0f4', '#fbefb2', '#fbd6c2', '#f6b4bc'];
const BANDN = ['藍色', '淺藍色', '淺青色', '黃色', '橘色', '粉紅色'];
const PRICE = '#d64550';
const bandIdx = nb => nb <= 1 ? [0] : Array.from({ length: nb }, (_, i) => Math.round(i * 5 / (nb - 1)));
const UP = '#e8a0aa', DOWN = '#9fd3b8'; // 台股慣例：紅漲綠跌（長條用淡色）
const ymd = d => d.toISOString().slice(0, 10);
const yearsAgo = n => { const d = new Date(); d.setFullYear(d.getFullYear() - n); return ymd(d); };
const chartW = () => Math.round(Math.max(330, Math.min(760, (document.getElementById('sqBody')?.clientWidth || 800) - 48)));
const narrow = () => chartW() < 500;
const yi = v => v == null ? DASH : Math.abs(v) >= 1e8 ? fmt(v / 1e8, 2) + ' 億' : fmt(v / 1e4, 0) + ' 萬';
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pct = (a, b) => (a != null && b ? (a / b) * 100 : null);
const yoy = (a, b) => (a != null && b != null && b > 0 ? (a / b - 1) * 100 : null);
const avg2 = (a, b) => (a != null && b != null ? (a + b) / 2 : a);
const sum = (...vs) => { let s = 0, any = false; for (const v of vs) if (v != null) { s += v; any = true; } return any ? s : null; };
const median = a => { const s = a.filter(v => v != null).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const QEND = ['03-31', '06-30', '09-30', '12-31'];

/* ---------- 圖表 ---------- */
const ChartTip = {
  el: null,
  init() {
    if (this.el) return; this.el = document.createElement('div'); this.el.className = 'ctip'; document.body.appendChild(this.el);
    const show = e => { const t = e.target.closest?.('[data-tip]'); if (!t) { this.el.style.display = 'none'; return; } this.el.innerHTML = t.dataset.tip; this.el.style.display = 'block'; const x = (e.touches?.[0]?.clientX ?? e.clientX), y = (e.touches?.[0]?.clientY ?? e.clientY); const w = this.el.offsetWidth; this.el.style.left = Math.min(innerWidth - w - 8, Math.max(8, x + 12)) + 'px'; this.el.style.top = (y + 16) + 'px'; };
    document.addEventListener('mousemove', show); document.addEventListener('touchstart', show, { passive: true });
  },
};
function niceTicks(lo, hi, n = 4) {
  if (lo === hi) { hi = lo + 1; }
  const span = hi - lo, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw);
  const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step, out = [];
  for (let v = a; v <= b + step / 2; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}
const axisFmt = (unit, dec) => v => fmt(v, dec ?? (Math.abs(v) < 10 && v % 1 ? 1 : 0)) + (unit === '%' ? '%' : '');
// 長條圖：單一序列，正負以基準線分開
function svgBars({ labels, values, tips, color = CAT[0], negColor = DOWN, height = 200, yFmt = v => fmt(v, 0) }) {
  const W = chartW(), H = height, L = 52, R = 8, T = 10, B = 26;
  const vals = values.map(v => v ?? 0), lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  const ticks = niceTicks(lo, hi); const y0 = ticks[0], y1 = ticks.at(-1);
  const sy = v => T + (1 - (v - y0) / (y1 - y0 || 1)) * (H - T - B);
  const n = values.length, bw = (W - L - R) / Math.max(1, n), gap = Math.min(2, bw * 0.2);
  const shown = labels.filter(Boolean).length;
  let g = ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${sy(t)}" y2="${sy(t)}" stroke="${t === 0 ? SC.axis : SC.grid}"/><text x="${L - 6}" y="${sy(t) + 4}" text-anchor="end" class="ax">${yFmt(t)}</text>`).join('');
  let li = 0;
  values.forEach((v, i) => {
    const x = L + i * bw + gap / 2, w = Math.max(1, bw - gap);
    if (v != null) { const ya = sy(Math.max(0, v)), yb = sy(Math.min(0, v)); const r = Math.min(4, w / 2, Math.max(0, yb - ya)); const neg = v < 0;
      g += `<path d="${neg ? `M${x},${ya} h${w} v${yb - ya - r} a${r},${r} 0 0 1 ${-r},${r} h${-(w - 2 * r)} a${r},${r} 0 0 1 ${-r},${-r} z` : `M${x},${yb} v${-(yb - ya - r)} a${r},${r} 0 0 1 ${r},${-r} h${w - 2 * r} a${r},${r} 0 0 1 ${r},${r} v${yb - ya - r} z`}" fill="${neg ? negColor : color}"/>`; }
    g += `<rect x="${L + i * bw}" y="${T}" width="${bw}" height="${H - T - B}" fill="transparent" data-tip="${esc(tips?.[i] || '')}"/>`;
    if (labels[i]) { if (W >= 500 || shown <= 9 || li % 2 === 0) g += `<text x="${L + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle" class="ax">${esc(labels[i])}</text>`; li++; }
  });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">${g}</svg>`;
}
// 折線圖：多序列，圖例＋末端標籤，十字線提示
function svgLines({ labels, series, tipFmt, height = 220, yFmt = v => fmt(v, 0) + '%', zero = true }) {
  const W = chartW(), H = height, L = 52, R = 84, T = 12, B = 26;
  const all = series.flatMap(s => s.values).filter(v => v != null); if (!all.length) return '<div class="muted small">— 沒有資料</div>';
  let lo = Math.min(...all), hi = Math.max(...all); if (zero) { lo = Math.min(0, lo); hi = Math.max(0, hi); } else { const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.1 || 1; lo = lo >= 0 ? Math.max(0, lo - pad) : lo - pad; hi += pad; }
  const ticks = niceTicks(lo, hi); const y0 = ticks[0], y1 = ticks.at(-1);
  const n = labels.length, sx = i => L + (n > 1 ? i / (n - 1) : 0.5) * (W - L - R), sy = v => T + (1 - (v - y0) / (y1 - y0 || 1)) * (H - T - B);
  let g = ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${sy(t)}" y2="${sy(t)}" stroke="${t === 0 ? SC.axis : SC.grid}"/><text x="${L - 6}" y="${sy(t) + 4}" text-anchor="end" class="ax">${yFmt(t)}</text>`).join('');
  const shown = labels.filter(Boolean).length; let li = 0;
  labels.forEach((l, i) => { if (!l) return; if (W >= 500 || shown <= 9 || li % 2 === 0) g += `<text x="${sx(i)}" y="${H - 8}" text-anchor="middle" class="ax">${esc(l)}</text>`; li++; });
  const ends = [];
  series.forEach((s, si) => {
    const color = s.color || CAT[si];
    let d = '', pen = false;
    s.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(v).toFixed(1)}`; pen = true; });
    g += `<path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>`;
    const last = s.values.map((v, i) => v != null ? i : -1).filter(i => i >= 0).at(-1);
    if (last != null) { g += `<circle cx="${sx(last)}" cy="${sy(s.values[last])}" r="4" fill="${color}" stroke="#fff" stroke-width="2"/>`; ends.push({ y: sy(s.values[last]), name: s.name, x: sx(last) }); }
  });
  ends.sort((a, b) => a.y - b.y); for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 14) ends[i].y = ends[i - 1].y + 14;
  if (series.length > 1) g += ends.map(e => `<text x="${e.x + 8}" y="${e.y + 4}" class="lbl">${esc(e.name)}</text>`).join('');
  const cw = (W - L - R) / Math.max(1, n - 1);
  labels.forEach((l, i) => { g += `<rect x="${sx(i) - cw / 2}" y="${T}" width="${cw}" height="${H - T - B}" fill="transparent" data-tip="${esc(tipFmt(i))}"/>`; });
  const legend = series.length > 1 ? `<div class="clegend">${series.map((s, si) => `<span><i style="background:${s.color || CAT[si]}"></i>${esc(s.name)}</span>`).join('')}</div>` : '';
  return `${legend}<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">${g}</svg>`;
}
// 百分比堆疊長條：每根加總為 100%，片段之間留白
function svgStack({ labels, cats, rows, tips, height = 220 }) {
  const W = chartW(), H = height, L = 44, R = 8, T = 8, B = 26;
  const n = rows.length, bw = (W - L - R) / Math.max(1, n), gap = Math.min(3, bw * 0.25);
  const sy = v => T + (1 - v / 100) * (H - T - B);
  let g = [0, 25, 50, 75, 100].map(t => `<line x1="${L}" x2="${W - R}" y1="${sy(t)}" y2="${sy(t)}" stroke="${t ? SC.grid : SC.axis}"/><text x="${L - 6}" y="${sy(t) + 4}" text-anchor="end" class="ax">${t}%</text>`).join('');
  const shown = labels.filter(Boolean).length; let li = 0;
  rows.forEach((r, i) => {
    const x = L + i * bw + gap / 2, w = Math.max(1, bw - gap);
    const tot = r ? r.reduce((s, v) => s + (v > 0 ? v : 0), 0) : 0;
    if (tot) { let acc = 0; r.forEach((v, j) => { if (!(v > 0)) return; const p = v / tot * 100; const ya = sy(acc + p), yb = sy(acc); acc += p; g += `<rect x="${x}" y="${ya}" width="${w}" height="${Math.max(0, yb - ya)}" fill="${cats[j].color}" stroke="#fff" stroke-width="1"/>`; }); }
    g += `<rect x="${L + i * bw}" y="${T}" width="${bw}" height="${H - T - B}" fill="transparent" data-tip="${esc(tips?.[i] || '')}"/>`;
    if (labels[i]) { if (W >= 500 || shown <= 9 || li % 2 === 0) g += `<text x="${L + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle" class="ax">${esc(labels[i])}</text>`; li++; }
  });
  return `<div class="clegend">${cats.map(c => `<span><i style="background:${c.color}"></i>${esc(c.name)}</span>`).join('')}</div><svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">${g}</svg>`;
}
// 河流圖：每週收盤（黑線）對照各條基準線；相鄰兩線之間填色
let clipSeq = 0;
function svgBand({ pts, lineLabels, legend, tip, closeName = '每週收盤價' }) {
  const W = chartW(), H = W < 500 ? 260 : 320, L = 46, R = 64, T = 12, B = 26;
  const n = pts.length, valid = pts.filter(p => p.bands), k = valid[0].bands.length;
  const maxC = Math.max(...pts.map(p => p.close)), maxB = Math.max(...valid.map(p => p.bands[k - 1]));
  const ticks = niceTicks(0, Math.max(maxC, Math.min(maxB, maxC * 1.8))); const y1 = ticks.at(-1);
  const sx = i => L + (n > 1 ? i / (n - 1) : 0.5) * (W - L - R), sy = v => T + (1 - v / y1) * (H - T - B);
  const id = 'sqclip' + (++clipSeq);
  let g = `<defs><clipPath id="${id}"><rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}"/></clipPath></defs>`;
  g += ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${sy(t)}" y2="${sy(t)}" stroke="${SC.grid}"/><text x="${L - 6}" y="${sy(t) + 4}" text-anchor="end" class="ax">${fmt(t, t < 10 && t % 1 ? 1 : 0)}</text>`).join('');
  const fills = bandIdx(k - 1).map(i => BANDC[i]);
  // 模型不適用的期間（例如虧損）留白，不把前後連起來
  const runs = []; let cur = null;
  pts.forEach((p, i) => { if (p.bands) { if (!cur) runs.push(cur = []); cur.push(i); } else cur = null; });
  let band = '';
  for (const run of runs) for (let b = 0; b < k - 1; b++) {
    const top = run.map(i => `${sx(i).toFixed(1)},${sy(pts[i].bands[b + 1]).toFixed(1)}`), bot = run.map(i => `${sx(i).toFixed(1)},${sy(pts[i].bands[b]).toFixed(1)}`).reverse();
    band += `<polygon points="${top.concat(bot).join(' ')}" fill="${fills[b]}" stroke="#fff" stroke-width="1"/>`;
  }
  g += `<g clip-path="url(#${id})">${band}</g>`;
  const lastV = valid.at(-1);
  const ends = lineLabels.map((l, b) => ({ y: Math.max(T + 4, Math.min(H - B, sy(lastV.bands[b]))), l })).sort((a, b) => b.y - a.y);
  for (let i = 1; i < ends.length; i++) if (ends[i - 1].y - ends[i].y < 13) ends[i].y = ends[i - 1].y - 13;
  g += ends.map(e => `<text x="${W - R + 6}" y="${e.y + 4}" class="lbl">${esc(e.l)}</text>`).join('');
  g += `<path d="${pts.map((p, i) => `${i ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(p.close).toFixed(1)}`).join('')}" fill="none" stroke="${PRICE}" stroke-width="2.5" clip-path="url(#${id})"/>`;
  g += `<circle cx="${sx(n - 1)}" cy="${sy(pts[n - 1].close)}" r="4.5" fill="${PRICE}" stroke="#fff" stroke-width="2"/>`;
  const yrs = new Set(pts.map(p => p.date.slice(0, 4))).size; let lastY = '', yi2 = 0;
  pts.forEach((p, i) => { const y = p.date.slice(0, 4); if (y !== lastY && i > 0) { if (!(narrow() && yrs > 7 && yi2 % 2)) g += `<text x="${sx(i)}" y="${H - 8}" text-anchor="middle" class="ax">${narrow() ? "'" + y.slice(2) : y}</text>`; yi2++; } lastY = y; });
  const cw = (W - L - R) / Math.max(1, n - 1);
  pts.forEach((p, i) => { g += `<rect x="${sx(i) - cw / 2}" y="${T}" width="${cw}" height="${H - T - B}" fill="transparent" data-tip="${esc(tip(p))}"/>`; });
  return `<div class="clegend"><span><i style="background:${PRICE}"></i>${esc(closeName)}</span>${legend.map((l, b) => `<span><i style="background:${fills[b]}"></i>${esc(l)}</span>`).join('')}</div>
    <svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">${g}</svg>`;
}

/* ---------- 版面小工具 ---------- */
const tbl = (head, rows) => `<div class="scroll"><table class="mini wide"><thead><tr>${head.map((h, i) => `<th class="${i ? '' : 'l'}">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td class="${i ? 'num' : 'l'}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const H3 = (t, sub, gap) => `<h3${gap ? ' style="margin-top:16px"' : ''}>${t}${sub ? ` <span class="tiny muted">${sub}</span>` : ''}</h3>`;
const about = (what, formula) => `<div class="sqabout">${what ? `<p class="small">${what}</p>` : ''}${formula ? `<div class="tiny muted">計算方式：${formula}</div>` : ''}</div>`;
const NA = (why, extra = '') => `<div class="sqna"><b>這一項沒辦法做</b><p class="small">${why}</p>${extra}</div>`;
const NONE = '<p class="muted">這檔股票沒有這項資料（可能是金融業、財報格式不同或上市時間太短）。</p>';
const P1 = v => v == null ? DASH : fmt(v, 1) + '%';
const PC = v => v == null ? DASH : `<span class="${cls(v)}">${sgn(v, 1)}</span>`;
const X = (v, u = ' 倍', d = 2) => v == null ? DASH : fmt(v, d) + u;
const qName = x => `${x.y} Q${x.q}`;
const qLab = qs => qs.map(x => qs.length <= 8 ? `${String(x.y).slice(2)}Q${x.q}` : x.q === 1 ? (qs.length > 24 || narrow() ? "'" + String(x.y).slice(2) : `${String(x.y).slice(2)}Q1`) : '');
const yLab = ys => ys.map(x => narrow() && ys.length > 6 ? "'" + String(x.y).slice(2) : String(x.y));
const mLab = ms => ms.map(x => ms.length <= 24 ? (x.m % 3 === 1 ? `${String(x.y).slice(2)}/${x.m}` : '') : x.m === 1 ? "'" + String(x.y).slice(2) : '');
const wLab = ws => { let last = ''; return ws.map((w, i) => { const y = w.date.slice(0, 4); const out = y !== last && i > 0 ? "'" + y.slice(2) : ''; last = y; return out; }); };
const dLab = arr => { let last = ''; const long = arr.length > 400; return arr.map((x, i) => { const k = long ? x.date.slice(0, 4) : x.date.slice(0, 7); const out = k !== last && i > 0 ? (long ? "'" + k.slice(2) : `${Number(k.slice(5))}月`) : ''; last = k; return out; }); };
const trim = (arr, has) => { const i = arr.findIndex(has); return i < 0 ? [] : arr.slice(i); };
const val = (x, k) => typeof k === 'function' ? k(x) : x[k];

// 季資料：折線（同單位的 1–4 條線）＋表格
function qLines(c, { title, sub, series, unit = '%', dec = 1, zero = true, rows = true, height }) {
  const qs = trim(c.qs, x => series.some(s => val(x, s.k) != null));
  if (!qs.length) return NONE;
  const f = v => v == null ? DASH : fmt(v, dec) + (unit === '%' ? '%' : unit ? ' ' + unit : '');
  return H3(title, sub) + svgLines({ labels: qLab(qs), series: series.map(s => ({ name: s.name, color: s.color, values: qs.map(x => val(x, s.k)) })), tipFmt: i => `<b>${qName(qs[i])}</b>${series.map(s => `<br>${s.name} ${f(val(qs[i], s.k))}`).join('')}`, yFmt: axisFmt(unit), zero, height })
    + (rows ? tbl(['季別', ...series.map(s => s.name)], qs.slice().reverse().map(x => [qName(x), ...series.map(s => f(val(x, s.k)))])) : '');
}
// 季資料：長條＋表格
function qBars(c, { title, sub, k, name, unit = '%', dec = 1, color, extra = [] }) {
  const qs = trim(c.qs, x => val(x, k) != null);
  if (!qs.length) return NONE;
  const f = v => v == null ? DASH : fmt(v, dec) + (unit === '%' ? '%' : unit ? ' ' + unit : '');
  return H3(title, sub) + svgBars({ labels: qLab(qs), values: qs.map(x => val(x, k)), tips: qs.map(x => `<b>${qName(x)}</b><br>${name} ${f(val(x, k))}${extra.map(([n, fn]) => `<br>${n} ${fn(x)}`).join('')}`), color: color || CAT[0], yFmt: axisFmt(unit) })
    + tbl(['季別', name, ...extra.map(e => e[0])], qs.slice().reverse().map(x => [qName(x), f(val(x, k)), ...extra.map(e => e[1](x))]));
}
// 成長率：單季年增與近四季年增
const growth = (c, name, k) => qLines(c, { title: `${name}成長率`, sub: '與去年同期比較', series: [{ name: '單季年增', k: k + 'Yoy' }, { name: '近四季年增', k: k + '4Yoy' }], zero: true })
  + about(`${name}和去年同期相比的變化。單季數字容易受季節或一次性因素影響，近四季合計較能看出趨勢。`, `（本期 ÷ 去年同期 − 1）× 100%；去年同期為負時不計算。`);
// 每週評價指標：折線＋區間統計＋年度表
function wMetric(c, { title, sub, k, unit, dec = 2, what, formula }) {
  const ws = trim(c.ws, w => w[k] != null).filter(w => w[k] != null);
  if (ws.length < 8) return NONE;
  const f = v => v == null ? DASH : fmt(v, dec) + unit;
  const vs = ws.map(w => w[k]).sort((a, b) => a - b), cur = ws.at(-1)[k];
  const rank = vs.filter(v => v <= cur).length / vs.length * 100;
  const years = [...new Set(ws.map(w => w.date.slice(0, 4)))].reverse().map(y => { const a = ws.filter(w => w.date.startsWith(y)).map(w => w[k]); return [y, f(Math.max(...a)), f(Math.min(...a)), f(a.reduce((s, v) => s + v, 0) / a.length), f(a.at(-1))]; });
  return H3(title, sub) + svgLines({ labels: wLab(ws), series: [{ name: title, values: ws.map(w => w[k]) }], tipFmt: i => `<b>${ws[i].date}</b><br>收盤 ${fmt(ws[i].close, 2)} 元<br>${title} ${f(ws[i][k])}`, yFmt: v => fmt(v, v < 10 && v % 1 ? 1 : 0) + (unit.trim() === '%' ? '%' : ''), zero: false })
    + `<div class="vgrid" style="margin:10px 0">${[['目前', f(cur)], ['區間最低', f(vs[0])], ['區間中位數', f(median(vs))], ['區間最高', f(vs.at(-1))], ['目前位置', `比 ${fmt(rank, 0)}% 的時間${unit.trim() === '%' ? '高' : '高'}`]].map(([l, v]) => `<div class="vitem"><span class="tiny muted">${l}</span><b>${v}</b></div>`).join('')}</div>`
    + tbl(['年度', '最高', '最低', '平均', '年底／最新'], years) + about(what, formula);
}
// 河流圖共用
// 判讀框：目前股價落在河流圖的哪一區
function verdict(pts, r, v) {
  const last = pts.at(-1); if (!last?.bands) return '';
  const lines = last.bands, nb = lines.length - 1, idxMap = bandIdx(nb);
  let idx = -1; for (let i = 0; i < lines.length; i++) if (last.close >= lines[i]) idx = i; if (idx === lines.length - 1) idx = nb;
  const yrs = Math.max(1, Math.round((Date.parse(pts.at(-1).date) - Date.parse(pts[0].date)) / 31557600000));
  const ci = idx < 0 ? 0 : idx >= nb ? 5 : idxMap[idx];
  let title, text;
  if (v.custom) ({ title, text } = v.custom(idx, r.labels));
  else {
    const level = idx >= nb - 1 ? 'high' : idx <= 0 ? 'low' : idx / (nb - 1) < 0.5 ? 'midlow' : idx / (nb - 1) > 0.5 ? 'midhigh' : 'mid';
    title = { high: `${yrs} 年高點`, low: `${yrs} 年低點`, midlow: '偏低區', mid: '中間區', midhigh: '偏高區' }[level];
    const L = v.lab || (x => x); const pos = idx < 0 ? `最下方那條線（${L(r.labels[0])}）以下` : idx >= nb ? `最上方那條線（${L(r.labels.at(-1))}）以上` : `中 ${L(r.labels[idx])} 到 ${r.labels[idx + 1]} 之間的${BANDN[ci]}區域`;
    const word = { high: '來到高點', low: '來到低點', midlow: '偏低的位置', mid: '中間的位置', midhigh: '偏高的位置' }[level];
    const tail = { high: '目前股價可能偏貴', low: '目前股價可能偏便宜', midlow: '目前股價相對便宜一些', mid: '目前股價大致在過去的合理範圍', midhigh: '目前股價相對貴一些' }[level];
    text = `目前股價位於 ${yrs} 年${v.name}河流圖${pos}，代表從${v.angle}角度來看，股價在近 ${yrs} 年屬於${word}。如果公司未來的${v.growth}和過去 ${yrs} 年差不多，${tail}。`;
  }
  return `<div class="sqverdict"><div class="sqvbox" style="background:${BANDC[ci]}"><span>${esc(v.lead || `目前股價位於${v.name}`)}</span><b>${esc(title)}</b></div><p class="small">${text}</p></div>`;
}
function bandItem(c, r, { title, sub, what, formula, tipExtra = () => '', summary = () => '', na = '這段期間不適用這個模型', v, table }) {
  if (!r) return NONE;
  if (!r.ok) return `<p class="muted">${esc(r.reason)}</p>`;
  const start = c.ws[0]?.date || '';
  let pts = r.points.filter(p => p.date >= start); pts = trim(pts, p => p.bands);
  if (pts.filter(p => p.bands).length < 8) return `<p class="muted">所選期間內${na}，請改看較長的期間。</p>`;
  const last = pts.at(-1);
  // 每月最後一週，最近 12 個月
  let tb = '';
  if (table) {
    const months = []; for (let i = pts.length - 1; i >= 0 && months.length < 12; i--) { const m = pts[i].date.slice(0, 7); if (!months.length || months.at(-1).date.slice(0, 7) !== m) months.push(pts[i]); }
    tb = H3(table.title, '每月最後一個交易週', 1) + tbl(['月份', '收盤價', table.base, table.mult, ...r.labels.slice().reverse()], months.map(p => [p.date.slice(0, 7), fmt(p.close, 2), p.base != null ? fmt(p.base, 2) : DASH, p.bands ? table.multFmt(p) : DASH, ...(p.bands ? p.bands.slice().reverse().map(x => fmt(x, 1)) : r.labels.map(() => DASH))]));
  }
  return H3(title, sub) + (v ? verdict(pts, r, v) : '') + svgBand({ pts, lineLabels: r.labels, legend: r.legend, tip: p => `<b>${p.date}</b><br>收盤 ${fmt(p.close, 2)} 元${p.bands ? tipExtra(p) + '<br>' + r.labels.map((l, b) => `${l}：${fmt(p.bands[b], 1)} 元`).reverse().join('<br>') : `<br>${na}`}` })
    + `<p class="small">${last.bands ? summary(last) : `最新一週${na}。`}</p>` + tb + about(what, formula);
}

/* ---------- 資料整理 ---------- */
const StockData = {
  pivot(rows) { const m = new Map(); for (const r of rows) { if (String(r.type).endsWith('_per')) continue; if (!m.has(r.date)) m.set(r.date, {}); m.get(r.date)[r.type] = num(r.value); } return m; },
  avail(q) { return q.q === 4 ? `${q.y + 1}-03-31` : `${q.y}-${['05-15', '08-14', '11-14'][q.q - 1]}`; },
  build({ fin, bs, cf, rev, price, div, own }) {
    const fm = this.pivot(fin), bm = this.pivot(bs), cm = this.pivot(cf);
    const dates = [...new Set([...fm.keys(), ...bm.keys()])].filter(d => QEND.includes(d.slice(5))).sort();
    const cfq = (date, key) => { // 現金流量表是年初累計數，換成單季
      const c = cm.get(date); if (!c || c[key] == null) return null;
      const q = QEND.indexOf(date.slice(5)); if (q === 0) return c[key];
      const p = cm.get(`${date.slice(0, 4)}-${QEND[q - 1]}`); return p?.[key] != null ? c[key] - p[key] : null;
    };
    const quarters = [];
    for (const date of dates) {
      const f = fm.get(date) || {}, b = bm.get(date) || {}, c = cm.get(date) || {};
      const y = Number(date.slice(0, 4)), q = QEND.indexOf(date.slice(5)) + 1;
      const x = { date, y, q, i: y * 4 + q - 1 };
      // 損益（單季）
      x.rev = f.Revenue ?? null; x.cogs = f.CostOfGoodsSold ?? null; x.gross = f.GrossProfit ?? null; x.opex = f.OperatingExpenses ?? null; x.op = f.OperatingIncome ?? null;
      x.nonop = f.TotalNonoperatingIncomeAndExpense ?? null; x.pretax = f.PreTaxIncome ?? f.IncomeBeforeIncomeTax ?? f.IncomeBeforeTaxFromContinuingOperations ?? null; x.tax = f.TAX ?? null;
      x.netAll = f.IncomeAfterTaxes ?? f.IncomeAfterTax ?? f.NetIncome ?? null; x.net = f.EquityAttributableToOwnersOfParent ?? x.netAll; x.eps = f.EPS ?? null;
      // 資產負債（期末）
      x.assets = b.TotalAssets ?? null; x.cash = b.CashAndCashEquivalents ?? null; x.ar = sum(b.AccountsReceivableNet, b.AccountsReceivableDuefromRelatedPartiesNet, b.NotesReceivableNet);
      x.inv = b.Inventories ?? null; x.prepay = b.Prepayments ?? null; x.curA = b.CurrentAssets ?? null; x.ppe = b.PropertyPlantAndEquipment ?? null;
      x.ltInv = sum(b.InvestmentAccountedForUsingEquityMethod, b.FinancialAssetsAtFairvalueThroughOtherComprehensiveIncomeNonCurrent, b.NonCurrentFinancialAssetsAtFairvalueThroughProfitOrLoss, b.FinancialAssetsAtAmortizedCostNonCurrent, b.NonCurrentAvailableForSaleFinancialAssets, b.NonCurrentHeldToMaturityFinancialAssets);
      x.nonCurA = b.NoncurrentAssets ?? null; x.longA = x.nonCurA != null ? x.nonCurA - (b.DeferredTaxAssets || 0) : null;
      x.stb = sum(b.ShorttermBorrowings, b.ShorttermNotesAndBillsPayable); x.ap = sum(b.AccountsPayable, b.AccountsPayableToRelatedParties, b.NotesPayable); x.contract = b.CurrentContractLiabilities ?? null;
      x.curL = b.CurrentLiabilities ?? null; x.ltcp = b.LongtermLiabilitiesCurrentPortion ?? null; x.bonds = b.BondsPayable ?? null; x.ltb = b.LongtermBorrowings ?? null; x.nonCurL = b.NoncurrentLiabilities ?? null; x.liab = b.Liabilities ?? null;
      x.shareCap = b.OrdinaryShare ?? b.CapitalStock ?? null; x.capSur = b.CapitalSurplus ?? null; x.retained = b.RetainedEarnings ?? null;
      x.equityP = b.EquityAttributableToOwnersOfParent ?? b.Equity ?? null; x.equity = b.Equity ?? x.equityP;
      x.nav = x.equityP != null && x.shareCap ? x.equityP / (x.shareCap / 10) : null;
      // 現金流量（單季）
      x.cfo = cfq(date, 'CashFlowsFromOperatingActivities') ?? cfq(date, 'NetCashInflowFromOperatingActivities');
      x.cfi = cfq(date, 'CashProvidedByInvestingActivities'); x.cff = cfq(date, 'CashFlowsProvidedFromFinancingActivities');
      x.capex = cfq(date, 'PropertyAndPlantAndEquipment') ?? (x.cfo != null ? 0 : null); x.fcf = x.cfo != null ? x.cfo + (x.capex || 0) : null;
      x.intExp = cfq(date, 'InterestExpense'); x.dep = cfq(date, 'Depreciation'); x.cashEnd = c.CashBalancesEndOfPeriod ?? null;
      if (x.rev != null || x.eps != null || x.assets != null) quarters.push(x);
    }
    // 第四季 EPS 是全年減前三季推算，少數公司的原始資料算錯；與「第四季淨利 × 前三季 EPS／淨利比例」差距超過 30% 時改用估算值並標註
    for (const x of quarters) {
      if (x.q !== 4 || x.eps == null || x.net == null) continue;
      const q123 = [1, 2, 3].map(q => quarters.find(p => p.y === x.y && p.q === q));
      if (q123.some(p => p?.eps == null || p?.net == null)) continue;
      const ne = q123.reduce((a, p) => a + p.net, 0), ee = q123.reduce((a, p) => a + p.eps, 0);
      if (!ne || Math.sign(ne) !== Math.sign(ee)) continue;
      const est = x.net * ee / ne;
      if (Math.abs(x.eps - est) > Math.max(0.3 * Math.abs(est), 0.05)) { x.epsRaw = x.eps; x.eps = Math.round(est * 100) / 100; x.epsEst = true; }
    }
    const byI = new Map(quarters.map(x => [x.i, x])), Q = i => byI.get(i);
    const ttm = (x, k, n = 4) => { let s = 0; for (let d = 0; d < n; d++) { const p = Q(x.i - d); if (!p || p[k] == null) return null; s += p[k]; } return s; };
    // 第一輪：近四季合計
    for (const x of quarters) for (const k of ['rev', 'gross', 'op', 'net', 'netAll', 'pretax', 'cogs', 'eps', 'cfo', 'capex', 'fcf', 'intExp']) x[k + '4'] = ttm(x, k);
    // 第二輪：比率
    for (const x of quarters) {
      const P = Q(x.i - 1), Y = Q(x.i - 4);
      x.gm = x.gross != null ? pct(x.gross, x.rev) : null; x.om = x.gross != null && x.op != null ? pct(x.op, x.rev) : null; x.ptm = pct(x.pretax, x.rev); x.nm = pct(x.net, x.rev);
      x.opexR = x.gross != null ? pct(x.opex, x.rev) : null; x.nonopShare = x.pretax > 0 && x.nonop != null ? x.nonop / x.pretax * 100 : null;
      const aA = avg2(x.assets, Y?.assets), aE = avg2(x.equity, Y?.equity), aEP = avg2(x.equityP, Y?.equityP);
      x.roe4 = x.net4 != null && aEP ? x.net4 / aEP * 100 : null; x.roa4 = x.netAll4 != null && aA ? x.netAll4 / aA * 100 : null;
      x.dpNm = pct(x.netAll4, x.rev4); x.dpAt = x.rev4 != null && aA ? x.rev4 / aA : null; x.dpEm = aA && aE ? aA / aE : null;
      x.dpRoe = x.dpNm != null && x.dpAt != null && x.dpEm != null ? x.dpNm * x.dpAt * x.dpEm : null;
      const aAR = avg2(x.ar, P?.ar), aInv = avg2(x.inv, P?.inv), aAP = avg2(x.ap, P?.ap), aPPE = avg2(x.ppe, P?.ppe), aA1 = avg2(x.assets, P?.assets);
      const fin = x.gross == null;
      x.arT = !fin && x.rev != null && aAR > 0 ? x.rev * 4 / aAR : null; x.invT = !fin && x.cogs > 0 && aInv > 0 ? x.cogs * 4 / aInv : null;
      x.ppeT = !fin && x.rev != null && aPPE > 0 ? x.rev * 4 / aPPE : null; x.atT = x.rev != null && aA1 > 0 ? x.rev * 4 / aA1 : null;
      x.dso = x.arT ? 365 / x.arT : null; x.dio = x.invT ? 365 / x.invT : null; x.dpo = !fin && x.cogs > 0 && aAP != null ? 365 * aAP / (x.cogs * 4) : null;
      x.opDays = x.dso != null ? x.dso + (x.dio || 0) : null; x.ccc = x.opDays != null && x.dpo != null ? x.opDays - x.dpo : null;
      x.contractR = !fin && x.contract != null && x.rev ? x.contract / x.rev * 100 : null; x.contractYoy = fin ? null : yoy(x.contract, Y?.contract);
      x.debt = pct(x.liab, x.assets); x.ltFund = !fin && x.ppe > 0 && x.equity != null ? (x.equity + (x.nonCurL || 0)) / x.ppe * 100 : null;
      x.curR = pct(x.curA, x.curL); x.quickR = x.curA != null && x.curL ? (x.curA - (x.inv || 0) - (x.prepay || 0)) / x.curL * 100 : null;
      x.intCov = x.intExp4 > 0 && x.pretax4 != null ? (x.pretax4 + x.intExp4) / x.intExp4 : null;
      x.cfoCurL = pct(x.cfo4, x.curL); x.cfoLiab = pct(x.cfo4, x.liab); x.ocfNi = x.netAll4 > 0 ? pct(x.cfo4, x.netAll4) : null;
      let s16 = 0, ok = true; for (let d = 0; d < 16; d++) { const p = Q(x.i - d); if (!p || p.netAll == null) { ok = false; break; } s16 += p.netAll; }
      const o = Q(x.i - 16); x.reinvest = ok && s16 > 0 && x.longA != null && o?.longA != null ? (x.longA - o.longA) / s16 * 100 : null;
      for (const k of ['rev', 'gross', 'op', 'net', 'eps']) { x[k + 'Yoy'] = yoy(x[k], Y?.[k]); x[k + '4Yoy'] = yoy(x[k + '4'], Y?.[k + '4']); }
      x.croic = x.fcf4 != null && x.equity != null && x.equity + (x.nonCurL || 0) > 0 ? x.fcf4 / (x.equity + (x.nonCurL || 0)) * 100 : null;
      x.borrow = sum(x.stb, x.ltcp, x.bonds, x.ltb); x.borrowR = pct(x.borrow, x.assets);
      const E12 = Q(x.i - 12); x.lynchG = x.eps4 > 0 && E12?.eps4 > 0 ? (Math.pow(x.eps4 / E12.eps4, 1 / 3) - 1) * 100 : null;
      const f12 = ttm(x, 'fcf', 12); x.fcfps3 = f12 != null && x.shareCap ? f12 / 3 / (x.shareCap / 10) : null;
    }
    // 第三輪：Piotroski F 分數（近四季，與一年前比較）
    const ltd = x => pct(x.nonCurL, x.assets), gm4 = x => x.gross4 != null ? pct(x.gross4, x.rev4) : null, at4 = x => x.rev4 != null && x.assets ? x.rev4 / x.assets : null;
    for (const x of quarters) {
      const Y = Q(x.i - 4); if (!Y || x.roa4 == null) continue;
      const t = (name, a, b, f) => [name, a != null && (b === undefined || b != null) ? f(a, b) : null];
      x.fTests = [
        t('ROA 為正', x.roa4, undefined, a => a > 0),
        t('營業現金流為正', x.cfo4, undefined, a => a > 0),
        t('ROA 比一年前高', x.roa4, Y.roa4, (a, b) => a > b),
        t('營業現金流大於稅後淨利', x.cfo4, x.netAll4, (a, b) => a > b),
        t('長期負債比率沒有上升', ltd(x), ltd(Y), (a, b) => a <= b),
        t('流動比率上升', x.curR, Y.curR, (a, b) => a > b),
        t('沒有發行新股', x.shareCap, Y.shareCap, (a, b) => a <= b * 1.001),
        t('毛利率上升', gm4(x), gm4(Y), (a, b) => a > b),
        t('總資產週轉率上升', at4(x), at4(Y), (a, b) => a > b),
      ];
      x.fN = x.fTests.filter(z => z[1] != null).length; x.fScore = x.fN >= 7 ? x.fTests.filter(z => z[1]).length : null;
    }
    // 年：四季加總，資產負債取第四季
    const byY = new Map(); for (const x of quarters) { if (!byY.has(x.y)) byY.set(x.y, []); byY.get(x.y).push(x); }
    const ysum = (a, k) => a.every(x => x[k] != null) ? a.reduce((s, x) => s + x[k], 0) : null;
    const years = [...byY.entries()].map(([y, a]) => {
      const q4 = a.find(x => x.q === 4) || a.at(-1), o = { y, n: a.length, partial: a.length < 4 };
      for (const k of ['rev', 'cogs', 'gross', 'opex', 'op', 'nonop', 'pretax', 'tax', 'netAll', 'net', 'eps', 'cfo', 'cfi', 'cff', 'capex', 'fcf', 'dep']) o[k] = ysum(a, k);
      for (const k of ['assets', 'liab', 'equity', 'equityP', 'debt', 'curR', 'nav', 'cashEnd']) o[k] = q4[k];
      o.gm = o.gross != null ? pct(o.gross, o.rev) : null; o.om = o.gross != null && o.op != null ? pct(o.op, o.rev) : null; o.nm = pct(o.net, o.rev); o.ptm = pct(o.pretax, o.rev);
      o.epsEst = a.some(x => x.epsEst);
      return o;
    }).filter(o => o.rev != null || o.eps != null);
    // 月營收
    const mm = rev.map(x => ({ y: x.revenue_year, m: x.revenue_month, rev: x.revenue })).sort((a, b) => a.y - b.y || a.m - b.m);
    const mk = (y, m) => y * 12 + m - 1; const map = new Map(mm.map(x => [mk(x.y, x.m), x]));
    const msum = (k, n) => { let s = 0; for (let d = 0; d < n; d++) { const p = map.get(k - d); if (!p) return null; s += p.rev; } return s; };
    mm.forEach(x => {
      const k = mk(x.y, x.m), ly = map.get(k - 12), pm = map.get(k - 1);
      x.yoy = ly?.rev ? (x.rev / ly.rev - 1) * 100 : null; x.mom = pm?.rev ? (x.rev / pm.rev - 1) * 100 : null;
      let c = 0, cl = 0, ok = true; for (let j = 1; j <= x.m; j++) { const a = map.get(mk(x.y, j)), b = map.get(mk(x.y - 1, j)); c += a?.rev || 0; if (!b) ok = false; else cl += b.rev; }
      x.cum = c; x.cumYoy = ok && cl ? (c / cl - 1) * 100 : null;
      const s3 = msum(k, 3), s12 = msum(k, 12), l3 = msum(k - 12, 3), l12 = msum(k - 12, 12);
      x.m3 = s3 != null ? s3 / 3 : null; x.m12 = s12 != null ? s12 / 12 : null; x.m3Yoy = yoy(s3, l3); x.m12Yoy = yoy(s12, l12);
    });
    // 現金股利（依除息日）
    const exd = div.map(x => ({ date: x.CashExDividendTradingDate || '', cash: (x.CashEarningsDistribution || 0) + (x.CashStatutorySurplus || 0) })).filter(x => x.date && x.cash > 0).sort((a, b) => a.date.localeCompare(b.date));
    const divIn = (date, years) => { const from = `${Number(date.slice(0, 4)) - years}${date.slice(4)}`; return exd.filter(x => x.date > from && x.date <= date).reduce((s, x) => s + x.cash, 0); };
    // 每週收盤＋當時看得到的財報數字
    const weeks = []; let wk = null;
    for (const p of price) { if (!p.close) continue; const d = new Date(p.date + 'T00:00:00Z'); const k = Math.floor((d.getTime() / 86400000 + 3) / 7); if (k !== wk) { weeks.push({ date: p.date, close: p.close }); wk = k; } else { weeks[weeks.length - 1] = { date: p.date, close: p.close }; } }
    const seq = quarters.map(q => [this.avail(q), q]).sort((a, b) => a[0].localeCompare(b[0]));
    let ptr = -1;
    for (const w of weeks) {
      while (ptr + 1 < seq.length && seq[ptr + 1][0] <= w.date) ptr++;
      const c = ptr >= 0 ? seq[ptr][1] : null;
      w.eps4 = c?.eps4 ?? null; w.nav = c?.nav ?? null; w.lynchG = c?.lynchG ?? null; w.fcfps3 = c?.fcfps3 ?? null;
      w.pe = w.eps4 > 0 ? w.close / w.eps4 : null; w.pb = w.nav > 0 ? w.close / w.nav : null;
      const d1 = divIn(w.date, 1), d3 = divIn(w.date, 3), d5 = divIn(w.date, 5);
      w.div1 = d1; w.div3 = d3 / 3; w.div5 = d5 / 5;
      w.dy = d1 ? d1 / w.close * 100 : (exd.length && exd[0].date < w.date ? 0 : null); w.avgDy = w.div5 ? w.div5 / w.close * 100 : null;
    }
    // 股利：依所屬年度（民國年）合計
    const dv = new Map();
    for (const x of div) {
      const m = String(x.year || '').match(/(\d+)/); if (!m) continue; const y = Number(m[1]) + 1911;
      const cash = (x.CashEarningsDistribution || 0) + (x.CashStatutorySurplus || 0), stock = (x.StockEarningsDistribution || 0) + (x.StockStatutorySurplus || 0);
      if (!cash && !stock) continue;
      const o = dv.get(y) || { y, cash: 0, stock: 0, parts: 0, exDates: [] }; o.cash += cash; o.stock += stock; o.parts++; if (x.CashExDividendTradingDate) o.exDates.push(x.CashExDividendTradingDate); dv.set(y, o);
    }
    const avgPrice = y => { const a = price.filter(p => p.date.startsWith(String(y + 1)) && p.close); return a.length ? a.reduce((s, p) => s + p.close, 0) / a.length : null; };
    const dividends = [...dv.values()].sort((a, b) => a.y - b.y).map(o => { const ap = avgPrice(o.y), ye = years.find(z => z.y === o.y && !z.partial); return { ...o, cash: Math.round(o.cash * 1e4) / 1e4, stock: Math.round(o.stock * 1e4) / 1e4, yield: ap ? (o.cash / ap) * 100 : null, eps: ye?.eps ?? null, payout: ye?.eps > 0 ? o.cash / ye.eps * 100 : null }; });
    const lastQ = quarters.filter(x => x.eps != null || x.rev != null).at(-1), lastM = mm.at(-1), lastP = price.at(-1), prevP = price.at(-2), lastW = weeks.at(-1);
    const v = own?.val;
    const d = {
      quarters, years, months: mm, weeks, dividends, isFin: quarters.length > 0 && quarters.every(x => x.gross == null),
      key: { close: lastP?.close ?? null, closeDate: lastP?.date || null, chg: lastP && prevP?.close ? (lastP.close / prevP.close - 1) * 100 : null,
        pe: v?.pe?.v ?? lastW?.pe ?? null, pb: v?.pb?.v ?? lastW?.pb ?? null, dy: v?.dy?.v ?? lastW?.dy ?? null, nav: lastQ?.nav ?? null, cash1y: lastW?.div1 || null,
        eps4: lastQ?.eps4 ?? null, eps4Prev: Q((lastQ?.i ?? 0) - 4)?.eps4 ?? null, roe4: lastQ?.roe4 ?? null, gm: lastQ?.gm ?? null, season: lastQ ? qName(lastQ) : '',
        rev: lastM?.rev ?? null, revYoy: lastM?.yoy ?? null, revLabel: lastM ? `${lastM.m} 月` : '' },
    };
    d.rivers = this.rivers(weeks);
    d.highlights = this.highlights(d, lastQ, lastM);
    return d;
  },
  // 由近 5％ 到 95％ 的分布決定倍數線
  multiples(ms, steps) {
    const s = ms.slice().sort((a, b) => a - b), q = f => s[Math.round(f * (s.length - 1))];
    const lo = q(0.05), hi = q(0.95);
    const step = steps.find(x => (hi - lo) / x <= 5) ?? steps.at(-1);
    const start = Math.max(step, Math.floor(lo / step) * step);
    const out = []; for (let m = start; out.length < 7 && (out.length < 4 || m - step < hi); m = Math.round((m + step) * 1e6) / 1e6) out.push(m);
    return { lines: out, min: s[0], max: s.at(-1), med: s[Math.floor(s.length / 2)] };
  },
  river(weeks, baseKey, { steps, unit, minPts = 26, why }) {
    const valid = weeks.filter(w => w[baseKey] > 0);
    if (valid.length < minPts) return { ok: false, reason: why };
    const m = this.multiples(valid.map(w => w.close / w[baseKey]), steps);
    const pts = weeks.map(w => ({ date: w.date, close: w.close, base: w[baseKey] > 0 ? w[baseKey] : null })); for (const p of pts) p.bands = p.base ? m.lines.map(k => k * p.base) : null;
    const lab = k => fmt(k, k % 1 ? (k * 10 % 1 ? 2 : 1) : 0);
    return { ok: true, points: pts, labels: m.lines.map(k => `${lab(k)}${unit}`), legend: m.lines.slice(0, -1).map((k, i) => `${lab(k)}–${lab(m.lines[i + 1])}${unit}`), min: m.min, max: m.max, med: m.med };
  },
  rivers(weeks) {
    const R = {};
    R.pe = this.river(weeks, 'eps4', { steps: [1, 2, 5, 10, 20, 50], unit: ' 倍', why: '近幾年多數期間近四季 EPS 為虧損或資料不足，本益比沒有意義，所以不畫河流圖。' });
    R.pb = this.river(weeks, 'nav', { steps: [0.1, 0.2, 0.5, 1, 2, 5], unit: ' 倍', why: '每股淨值資料不足或為負，無法畫股價淨值比河流圖。' });
    // 平均現金股息河流圖：以殖利率標示（價格 = 平均股息 ÷ 殖利率）
    {
      const valid = weeks.filter(w => w.div5 > 0);
      if (valid.length < 26) R.avgdiv = { ok: false, reason: '近五年發放的現金股利不足，無法畫平均現金股息河流圖。' };
      else {
        const ys = valid.map(w => w.div5 / w.close * 100).sort((a, b) => a - b), q = f => ys[Math.round(f * (ys.length - 1))];
        const lo = q(0.05), hi = q(0.95), step = [0.25, 0.5, 1, 2, 5].find(x => (hi - lo) / x <= 5) ?? 5;
        const lv = []; for (let y = Math.max(step, Math.floor(lo / step) * step); lv.length < 7 && (lv.length < 4 || y - step < hi); y = Math.round((y + step) * 1e6) / 1e6) lv.push(y);
        lv.reverse(); // 殖利率高＝價格低，放最下面
        const pts = weeks.map(w => ({ date: w.date, close: w.close, base: w.div5 > 0 ? w.div5 : null })); for (const p of pts) p.bands = p.base ? lv.map(y => p.base / (y / 100)) : null;
        const f = y => String(Math.round(y * 100) / 100);
        R.avgdiv = { ok: true, points: pts, labels: lv.map(y => `${f(y)}%`), legend: lv.slice(0, -1).map((y, i) => `殖利率 ${f(lv[i + 1])}–${f(y)}%`), min: ys[0], max: ys.at(-1), med: ys[Math.floor(ys.length / 2)] };
      }
    }
    // 彼得林區：合理本益比 = EPS 成長率；便宜 = 一半、昂貴 = 兩倍
    {
      const pts = weeks.map(w => { const ok = w.eps4 > 0 && w.lynchG > 0, g = ok ? Math.min(30, w.lynchG) : null; return { date: w.date, close: w.close, g, eps4: w.eps4, bands: ok ? [0.5, 1, 2].map(k => k * g * w.eps4) : null }; });
      R.lynch = pts.filter(p => p.bands).length < 26 ? { ok: false, reason: '近三年 EPS 沒有成長（或為虧損），彼得林區評價不適用。' } : { ok: true, points: pts, labels: ['便宜', '合理', '昂貴'], legend: ['便宜到合理', '合理到昂貴'] };
    }
    // 股利折現、現金流折現：永續成長 2%，折現率 6%–15%
    const G = 0.02, RATES = [15, 12, 10, 8, 6];
    const dcf = (key, why) => {
      const pts = weeks.map(w => { const v = w[key] > 0 ? w[key] : null; return { date: w.date, close: w.close, base: v, bands: v ? RATES.map(r => v * (1 + G) / (r / 100 - G)) : null, implied: v ? (v * (1 + G) / w.close + G) * 100 : null }; });
      return pts.filter(p => p.bands).length < 26 ? { ok: false, reason: why } : { ok: true, points: pts, labels: RATES.map(r => `${r}%`), legend: RATES.slice(0, -1).map((r, i) => `折現率 ${RATES[i + 1]}–${r}%`) };
    };
    R.ddm = dcf('div3', '近三年沒有足夠的現金股利，股利折現評價不適用。');
    R.dcf = dcf('fcfps3', '近三年自由現金流合計為負或資料不足，現金流折現評價不適用。');
    return R;
  },
  highlights(d, q, m) {
    const out = [], ms = d.months;
    if (m?.yoy != null) { const up = m.yoy >= 0; let k = 0; for (let i = ms.length - 1; i >= 0 && ms[i].yoy != null && (ms[i].yoy >= 0) === up; i--) k++; out.push(`${m.y}/${m.m} 營收年${up ? '增' : '減'} ${fmt(Math.abs(m.yoy), 1)}%，已連續 ${k} 個月年${up ? '增' : '減'}`); }
    if (m?.m3Yoy != null && m?.m12Yoy != null) out.push(`近 3 個月營收年增 ${sgn(m.m3Yoy, 1)}，${m.m3Yoy > m.m12Yoy ? '高於' : '低於'}近 12 個月的 ${sgn(m.m12Yoy, 1)}（營收動能${m.m3Yoy > m.m12Yoy ? '轉強' : '轉弱'}）`);
    if (q?.eps4 != null) { const p = d.key.eps4Prev; out.push(`近四季 EPS ${fmt(q.eps4, 2)} 元${p > 0 ? `，比前一年同期${q.eps4 >= p ? '成長' : '衰退'} ${fmt(Math.abs(q.eps4 / p - 1) * 100, 1)}%` : ''}`); }
    if (q?.roe4 != null) out.push(`近四季 ROE ${fmt(q.roe4, 1)}%${q.debt != null ? `，負債比 ${fmt(q.debt, 1)}%` : ''}`);
    const fq = d.quarters.filter(x => x.fScore != null).at(-1); if (fq) out.push(`Piotroski F 分數 ${fq.fScore} / 9（${qName(fq)}）`);
    const ws = d.weeks.slice(-260).filter(w => w.pe != null); if (ws.length > 50) { const cur = ws.at(-1).pe, r = ws.filter(w => w.pe <= cur).length / ws.length * 100; out.push(`本益比 ${fmt(cur, 1)} 倍，比近五年 ${fmt(r, 0)}% 的時間高`); }
    return out;
  },
  chips(inst, margin, share) {
    const days = new Map();
    for (const r of inst) {
      const o = days.get(r.date) || { date: r.date, f: 0, t: 0, d: 0 }; const v = ((r.buy || 0) - (r.sell || 0)) / 1000;
      if (/^Foreign/.test(r.name)) o.f += v; else if (r.name === 'Investment_Trust') o.t += v; else if (/^Dealer/.test(r.name)) o.d += v;
      days.set(r.date, o);
    }
    const inst2 = [...days.values()].sort((a, b) => a.date.localeCompare(b.date)); let cf = 0, ct = 0, cd = 0;
    for (const x of inst2) { x.all = x.f + x.t + x.d; cf += x.f; ct += x.t; cd += x.d; x.cf = cf; x.ct = ct; x.cd = cd; }
    const marg = margin.map(r => ({ date: r.date, m: r.MarginPurchaseTodayBalance, s: r.ShortSaleTodayBalance, mChg: r.MarginPurchaseTodayBalance - r.MarginPurchaseYesterdayBalance, sChg: r.ShortSaleTodayBalance - r.ShortSaleYesterdayBalance })).sort((a, b) => a.date.localeCompare(b.date));
    for (const x of marg) x.ratio = x.m ? x.s / x.m * 100 : null;
    const sh = []; let wk = null;
    for (const r of share.slice().sort((a, b) => a.date.localeCompare(b.date))) { const k = Math.floor((Date.parse(r.date + 'T00:00:00Z') / 86400000 + 3) / 7); const o = { date: r.date, ratio: r.ForeignInvestmentSharesRatio, limit: r.ForeignInvestmentUpperLimitRatio }; if (k !== wk) { sh.push(o); wk = k; } else sh[sh.length - 1] = o; }
    return { inst: inst2, margin: marg, foreign: sh };
  },
};

/* ---------- 分析項目（對照財報狗個股頁的選單） ---------- */
const GROUPS = [['fs', '財務報表'], ['profit', '獲利能力'], ['safety', '安全性分析'], ['growth', '成長力分析'], ['value', '價值評估'], ['chip', '董監與籌碼'], ['key', '關鍵指標'], ['product', '產品組合']];
const MOPS_LINK = '<a href="https://mops.twse.com.tw/mops/#/web/t100sb02_1" target="_blank" rel="noopener">到公開資訊觀測站查法說會 ↗</a>';
// 電子書：公開資訊觀測站的季報、年報檔案。網站擋跨網域與程式讀取，所以只連到官方「該公司該年度」的檔案清單，由使用者自己點開
const docList = (code, rocYear, mtype) => `https://doc.twse.com.tw/server-java/t57sb01?step=1&colorchg=1&co_id=${encodeURIComponent(code)}&year=${rocYear}&mtype=${mtype}`;
function reportRows(quarters, code, today) {
  const ys = new Map();
  for (const x of quarters) {
    if (x.rev == null && x.eps == null && x.assets == null) continue;
    if (!ys.has(x.y)) ys.set(x.y, { y: x.y, qs: [], quarterly: docList(code, x.y - 1911, 'A'), annual: null });
    ys.get(x.y).qs.push(x.q);
  }
  // 年報在隔年股東會前上傳，官方查詢的年度要填股東會那一年
  for (const r of ys.values()) if (today >= `${r.y + 1}-04-01`) r.annual = docList(code, r.y + 1 - 1911, 'F');
  return [...ys.values()].sort((a, b) => b.y - a.y);
}
function reportFiles(c) {
  const rows = reportRows(c.d.quarters, c.code, ymd(new Date())); if (!rows.length) return NONE;
  const link = (url, text) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${text} ↗</a>`;
  return H3('季報與年報', '公開資訊觀測站的原始 PDF')
    + tbl(['年度', '已公布', '每季財報', '股東會年報'], rows.map(r => [String(r.y), r.qs.length > 1 ? `Q${Math.min(...r.qs)}–Q${Math.max(...r.qs)}` : `Q${r.qs[0]}`, link(r.quarterly, '季報檔案'), r.annual ? link(r.annual, '年報檔案') : '<span class="muted">尚未上傳</span>']))
    + about('點連結會開啟這家公司當年度的檔案清單，再點「電子檔案」欄的檔名就能看 PDF。季報通常選「IFRSs合併財報」；年報清單裡也有開會通知、議事手冊，請選「股東會年報」，通常在隔年股東會前上傳。第四季財報就是全年財報。')
    + '<p class="tiny muted">如果出現「因為安全性考量，您所執行的頁面無法呈現」，可能是短時間內開太多次被網站暫時擋下，過幾分鐘再試。</p>';
}
const PRODUCT_WHY = '這些數字來自年報和財報附註裡的文字表格，沒有免費、可自動讀取的公開資料；財報狗是自己逐家整理的。';
const per = c => `<div class="tabs sqper">${[['q', '季'], ['y', '年']].map(([v, l]) => `<button data-per="${v}" class="${c.per === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
// 報表（項目為列、期別為欄）
function statement(c, rowsDef, { title, note }) {
  const cols = c.per === 'y' ? c.d.years.filter(x => !x.partial).slice(-6).reverse() : c.d.quarters.filter(x => x.rev != null || x.eps != null || x.assets != null).slice(-8).reverse();
  if (!cols.length) return NONE;
  const lab = x => c.per === 'y' ? String(x.y) : qName(x);
  return `${H3(title, c.per === 'y' ? '全年' : '單季', 1)}${tbl([c.per === 'y' ? '項目＼年度' : '項目＼季別', ...cols.map(lab)], rowsDef.map(([name, f, bold]) => [bold ? `<b>${name}</b>` : name, ...cols.map(x => f(x))]))}${note ? `<div class="tiny muted" style="margin-top:6px">${note}</div>` : ''}`;
}
function periodLines(c, { title, sub, series, unit = '億' }) {
  const rows = c.per === 'y' ? c.ys.filter(x => !x.partial) : c.qs;
  const xs = trim(rows, x => series.some(s => x[s.k] != null)); if (!xs.length) return NONE;
  const labels = c.per === 'y' ? yLab(xs) : qLab(xs), nm = x => c.per === 'y' ? `${x.y} 年` : qName(x);
  return per(c) + H3(title, sub) + svgLines({ labels, series: series.map(s => ({ name: s.name, values: xs.map(x => x[s.k] != null ? x[s.k] / 1e8 : null) })), tipFmt: i => `<b>${nm(xs[i])}</b>${series.map(s => `<br>${s.name} ${yi(xs[i][s.k])}`).join('')}`, yFmt: v => fmt(v, Math.abs(v) < 10 && v % 1 ? 1 : 0) + (unit === '億' ? '' : unit) });
}
const ASSET_CATS = [['現金', CAT[0]], ['應收帳款', CAT[1]], ['存貨', CAT[2]], ['其他流動資產', CAT[3]], ['長期投資', CAT[4]], ['不動產廠房設備', CAT[5]], ['其他非流動資產', CAT[6]]].map(([name, color]) => ({ name, color }));
const assetParts = x => x.assets == null || x.curA == null || x.nonCurA == null ? null : [x.cash || 0, x.ar || 0, x.inv || 0, Math.max(0, x.curA - (x.cash || 0) - (x.ar || 0) - (x.inv || 0)), x.ltInv || 0, x.ppe || 0, Math.max(0, x.nonCurA - (x.ltInv || 0) - (x.ppe || 0))];
const LE_CATS = [['短期借款', CAT[0]], ['應付帳款', CAT[1]], ['合約負債', CAT[2]], ['其他流動負債', CAT[3]], ['非流動負債', CAT[4]], ['股本與資本公積', CAT[5]], ['保留盈餘與其他權益', CAT[6]]].map(([name, color]) => ({ name, color }));
const leParts = x => x.curL == null || x.equity == null ? null : [x.stb || 0, x.ap || 0, x.contract || 0, Math.max(0, x.curL - (x.stb || 0) - (x.ap || 0) - (x.contract || 0)), x.nonCurL || 0, (x.shareCap || 0) + (x.capSur || 0), Math.max(0, x.equity - (x.shareCap || 0) - (x.capSur || 0))];
function composition(c, cats, parts, title, what) {
  const qs = c.qs.filter(x => parts(x)); if (!qs.length) return c.d.isFin ? '<p class="muted">金融業的資產負債表沒有流動／非流動之分，這裡只能看總額，請到「財務報表 → 損益表」切換查看。</p>' : NONE;
  const tip = x => { const p = parts(x), t = p.reduce((s, v) => s + v, 0); return `<b>${qName(x)}</b>` + cats.map((k, j) => `<br>${k.name} ${yi(p[j])}（${fmt(p[j] / t * 100, 1)}%）`).reverse().join(''); };
  const last = qs.slice(-8).reverse();
  return H3(title, '各項目占總額的比例，期末數') + svgStack({ labels: qLab(qs), cats, rows: qs.map(parts), tips: qs.map(tip) })
    + tbl(['項目＼季別', ...last.map(qName)], cats.map((k, j) => [k.name, ...last.map(x => { const p = parts(x), t = p.reduce((s, v) => s + v, 0); return `${yi(p[j])}<br><span class="tiny muted">${fmt(p[j] / t * 100, 1)}%</span>`; })]))
    + about(what);
}
function chipsPane(c, kind) {
  const ch = c.d.chips;
  if (c.chipErr) return `<p>籌碼資料讀取失敗：${esc(c.chipErr)}</p>`;
  if (!ch) return '<p class="muted">讀取籌碼資料中…</p>';
  if (kind === 'inst') {
    const a = ch.inst; if (!a.length) return NONE; const l60 = a.slice(-60);
    return H3('三大法人買賣超', `近 ${l60.length} 個交易日合計，單位：張`) + svgBars({ labels: l60.map((x, i) => i % 10 === 0 ? `${Number(x.date.slice(5, 7))}/${Number(x.date.slice(8))}` : ''), values: l60.map(x => x.all), tips: l60.map(x => `<b>${x.date}</b><br>外資 ${fmt(x.f, 0)}｜投信 ${fmt(x.t, 0)}｜自營商 ${fmt(x.d, 0)}<br>合計 ${fmt(x.all, 0)} 張`), color: UP, yFmt: v => fmt(v, 0) })
      + H3('近一年累計買賣超', '單位：張', 1) + svgLines({ labels: dLab(a), series: [{ name: '外資', values: a.map(x => x.cf) }, { name: '投信', values: a.map(x => x.ct) }, { name: '自營商', values: a.map(x => x.cd) }], tipFmt: i => `<b>${a[i].date}</b><br>外資累計 ${fmt(a[i].cf, 0)}<br>投信累計 ${fmt(a[i].ct, 0)}<br>自營商累計 ${fmt(a[i].cd, 0)}`, yFmt: v => fmt(v, 0) })
      + tbl(['日期', '外資', '投信', '自營商', '合計'], a.slice(-20).reverse().map(x => [x.date, PCn(x.f), PCn(x.t), PCn(x.d), PCn(x.all)]))
      + about('外資、投信、自營商每天的買進減賣出張數。紅色是買超、綠色是賣超。', '（買進股數 − 賣出股數）÷ 1000；外資含外資自營商，自營商含自行買賣與避險。');
  }
  if (kind === 'foreign') {
    const a = ch.foreign; if (!a.length) return NONE;
    return H3('外資持股比率', '每週最後一個交易日') + svgLines({ labels: dLab(a), series: [{ name: '外資持股比率', values: a.map(x => x.ratio) }], tipFmt: i => `<b>${a[i].date}</b><br>外資持股 ${P1(a[i].ratio)}${a[i].limit != null ? `<br>投資上限 ${P1(a[i].limit)}` : ''}`, yFmt: v => fmt(v, v % 1 ? 1 : 0) + '%', zero: false })
      + tbl(['日期', '外資持股比率', '週變化'], a.slice(-12).reverse().map((x, i, arr) => [x.date, P1(x.ratio), arr[i + 1] ? PCpt(x.ratio - arr[i + 1].ratio) : DASH]))
      + about('外資（含陸資）持有的股數占發行股數的比率，可以看出外資長期加碼或減碼。');
  }
  if (kind === 'margin') {
    const a = ch.margin; if (!a.length) return NONE;
    return H3('融資餘額', '單位：張') + svgLines({ labels: dLab(a), series: [{ name: '融資餘額', values: a.map(x => x.m) }], tipFmt: i => `<b>${a[i].date}</b><br>融資餘額 ${fmt(a[i].m, 0)} 張（${sgn(a[i].mChg, 0, ' 張')}）`, yFmt: v => fmt(v, 0), zero: false, height: 180 })
      + H3('融券餘額', '單位：張', 1) + svgLines({ labels: dLab(a), series: [{ name: '融券餘額', color: CAT[1], values: a.map(x => x.s) }], tipFmt: i => `<b>${a[i].date}</b><br>融券餘額 ${fmt(a[i].s, 0)} 張（${sgn(a[i].sChg, 0, ' 張')}）<br>券資比 ${P1(a[i].ratio)}`, yFmt: v => fmt(v, 0), zero: false, height: 180 })
      + tbl(['日期', '融資餘額', '融資增減', '融券餘額', '融券增減', '券資比'], a.slice(-20).reverse().map(x => [x.date, fmt(x.m, 0), PCn(x.mChg), fmt(x.s, 0), PCn(x.sChg), P1(x.ratio)]))
      + about('融資是散戶借錢買股、融券是借股票來賣。融資快速增加代表散戶追價，券資比高時可能有軋空行情。', '券資比 = 融券餘額 ÷ 融資餘額 × 100%。');
  }
  return '';
}
const PCn = v => { if (v == null) return DASH; const r = Math.round(v); return `<span class="${cls(r)}">${r > 0 ? '+' : ''}${fmt(r, 0)}</span>`; };
const PCpt = v => v == null ? DASH : `<span class="${cls(v)}">${v > 0 ? '+' : ''}${fmt(v, 2)} 個百分點</span>`;
function ownHistory(c, { title, idx, name, what, empty }) {
  const h = (c.d.own?.insider?.history || []).filter(r => r[idx] != null);
  if (!h.length) return `<p class="muted">${empty || '公開資料目前沒有這檔股票的董監持股申報。'}</p>`;
  const chart = h.length >= 3 ? svgLines({ labels: h.map((r, i) => i === 0 || r[0].endsWith('-01') ? r[0].slice(2).replace('-', '/') : ''), series: [{ name, values: h.map(r => r[idx]) }], tipFmt: i => `<b>${h[i][0]}</b><br>${name} ${P1(h[i][idx])}`, yFmt: v => fmt(v, v % 1 ? 1 : 0) + '%', zero: false, height: 180 }) : '';
  return H3(title, '每月申報') + chart + `<div class="vgrid" style="margin:8px 0"><div class="vitem"><span class="tiny muted">${esc(h.at(-1)[0])}</span><b>${P1(h.at(-1)[idx])}</b></div>${h.length > 1 ? `<div class="vitem"><span class="tiny muted">比上個月</span><b>${PCpt(h.at(-1)[idx] - h.at(-2)[idx])}</b></div>` : ''}</div>`
    + tbl(['月份', name], h.slice().reverse().slice(0, 24).map(r => [r[0], P1(r[idx])]))
    + about(what, null) + `<div class="tiny muted">證交所與櫃買中心的公開資料只有最新一個月，本站從 2026 年 10 月開始每月收集，歷史會一個月一個月累積。</div>`;
}

const ITEMS = [
  // 財務報表
  { id: 'monthly-revenue', g: 'fs', name: '每月營收', r: c => {
    const m = c.ms; if (!m.length) return '<p class="muted">沒有月營收資料。</p>';
    return H3('每月營收', `近 ${m.length} 個月，單位：億元`) + svgBars({ labels: mLab(m), values: m.map(x => x.rev / 1e8), tips: m.map(x => `<b>${x.y}/${String(x.m).padStart(2, '0')}</b><br>營收 ${yi(x.rev)}元<br>年增 ${sgn(x.yoy, 1)}｜月增 ${sgn(x.mom, 1)}`), yFmt: v => fmt(v, v >= 100 || v === 0 ? 0 : 1) })
      + H3('營收年增率', '與去年同月比較；紅色成長、綠色衰退', 1) + svgBars({ labels: mLab(m), values: m.map(x => x.yoy), tips: m.map(x => `<b>${x.y}/${String(x.m).padStart(2, '0')}</b><br>年增 ${sgn(x.yoy, 1)}`), color: UP, yFmt: v => fmt(v, 0) + '%', height: 150 })
      + tbl(['月份', '營收', '月增率', '年增率', '今年累計', '累計年增'], c.d.months.slice(-24).reverse().map(x => [`${x.y}/${String(x.m).padStart(2, '0')}`, yi(x.rev), PC(x.mom), PC(x.yoy), yi(x.cum), PC(x.cumYoy)]))
      + about('公司每個月的營業收入，上市櫃公司須在次月 10 日前公布，是最即時的營運數字。'); } },
  { id: 'eps', g: 'fs', also: ['profit'], name: '每股盈餘', r: c => {
    const qs = trim(c.qs, x => x.eps != null); if (!qs.length) return NONE; const ys = c.ys.filter(x => x.eps != null);
    return H3('每季 EPS', '單季，單位：元') + svgBars({ labels: qLab(qs), values: qs.map(x => x.eps), tips: qs.map(x => `<b>${qName(x)}</b><br>EPS ${fmt(x.eps, 2)} 元${x.epsEst ? `（估算，原始資料 ${fmt(x.epsRaw, 2)}）` : ''}${x.epsYoy != null ? `<br>年增 ${sgn(x.epsYoy, 1)}` : ''}`), yFmt: v => fmt(v, Math.abs(v) < 10 && v !== 0 ? 1 : 0) })
      + H3('年度 EPS', '', 1) + svgBars({ labels: yLab(ys), values: ys.map(x => x.eps), tips: ys.map(x => `<b>${x.y} 年</b><br>EPS ${fmt(x.eps, 2)} 元${x.partial ? `（只有 ${x.n} 季）` : ''}`), height: 170, yFmt: v => fmt(v, Math.abs(v) < 10 && v !== 0 ? 1 : 0) })
      + tbl(['季別', '單季 EPS', '年增率', '近四季 EPS'], qs.slice().reverse().map(x => [qName(x), fmt(x.eps, 2) + (x.epsEst ? ' <span class="tiny muted" title="原始資料與淨利對不上，依淨利估算">估</span>' : ''), PC(x.epsYoy), x.eps4 != null ? fmt(x.eps4, 2) : DASH]))
      + (qs.some(x => x.epsEst) ? '<div class="tiny muted">標「估」的第四季 EPS：原始資料和當季淨利對不上，改用「第四季淨利 × 前三季 EPS／淨利比例」估算。</div>' : '')
      + about('每一股賺多少錢，是本益比的分母。', '歸屬母公司業主的淨利 ÷ 加權平均流通股數。'); } },
  { id: 'nav', g: 'fs', name: '每股淨值', r: c => qBars(c, { title: '每股淨值', sub: '期末，單位：元', k: 'nav', name: '每股淨值', unit: '元', dec: 2, extra: [['母公司權益', x => yi(x.equityP)], ['股本', x => yi(x.shareCap)]] })
      + about('每一股分到的公司淨資產，是股價淨值比的分母。持續上升代表公司幫股東累積資產。', '歸屬母公司業主權益 ÷（普通股股本 ÷ 面額 10 元）。') },
  { id: 'income-statement', g: 'fs', name: '損益表', r: c => periodLines(c, { title: '營收與獲利', sub: '單位：億元', series: [{ name: '營業收入', k: 'rev' }, { name: '營業毛利', k: 'gross' }, { name: '營業利益', k: 'op' }, { name: '稅後淨利', k: 'net' }] })
      + statement(c, [['營業收入', x => yi(x.rev), 1], ['營業成本', x => yi(x.cogs)], ['營業毛利', x => yi(x.gross)], ['營業費用', x => yi(x.opex)], ['營業利益', x => yi(x.op), 1], ['業外收支', x => yi(x.nonop)], ['稅前淨利', x => yi(x.pretax)], ['所得稅', x => yi(x.tax)], ['稅後淨利', x => yi(x.netAll)], ['歸屬母公司淨利', x => yi(x.net), 1], ['EPS（元）', x => x.eps != null ? `<b>${fmt(x.eps, 2)}</b>${x.epsEst ? ' <span class="tiny muted">估</span>' : ''}` : DASH], ['毛利率', x => P1(x.gm)], ['營業利益率', x => P1(x.om)], ['稅後淨利率', x => P1(x.nm)]], { title: '損益表', note: '季報的第四季為全年減前三季；年報只列四季都有資料的完整年度。金融業沒有營業成本與毛利，相關欄位顯示「—」。' }) },
  { id: 'assets', g: 'fs', name: '總資產', r: c => composition(c, ASSET_CATS, assetParts, '資產組成', '資產包括現金、應收帳款、存貨、長期投資與廠房設備等。存貨或應收帳款占比突然變高，要留意是否賣不出去或收不到錢。') },
  { id: 'liabilities-and-equity', g: 'fs', name: '負債和股東權益', r: c => composition(c, LE_CATS, leParts, '負債與股東權益組成', '資金來源：向銀行借、欠供應商、預收客戶的錢（合約負債），或股東出資與歷年保留的盈餘。') },
  { id: 'cash-flow-statement', g: 'fs', name: '現金流量表', r: c => periodLines(c, { title: '現金流量', sub: '單位：億元', series: [{ name: '營業現金流', k: 'cfo' }, { name: '投資現金流', k: 'cfi' }, { name: '籌資現金流', k: 'cff' }, { name: '自由現金流', k: 'fcf' }] })
      + statement(c, [['營業活動現金流', x => yi(x.cfo), 1], ['投資活動現金流', x => yi(x.cfi)], ['籌資活動現金流', x => yi(x.cff)], ['資本支出', x => yi(x.capex)], ['自由現金流', x => yi(x.fcf), 1], ['折舊', x => yi(x.dep)], ['期末現金', x => yi(x.cashEnd)]], { title: '現金流量表', note: '原始報表是年初累計數，季報已換算成單季。自由現金流 = 營業現金流 − 資本支出（取得不動產、廠房及設備）。' }) },
  { id: 'dividend-policy', g: 'fs', name: '股利政策', r: c => {
    const ys = c.d.dividends.slice(-12).reverse(); if (!ys.length) return '<p class="muted">沒有股利紀錄。</p>';
    return H3('歷年股利', '依股利所屬年度合計') + svgBars({ labels: yLab(ys.slice().reverse()), values: ys.slice().reverse().map(x => x.cash), tips: ys.slice().reverse().map(x => `<b>${x.y} 年度</b><br>現金 ${fmt(x.cash, 2)} 元${x.stock ? `<br>股票 ${fmt(x.stock, 2)} 元` : ''}${x.payout != null ? `<br>發放率 ${P1(x.payout)}` : ''}`), height: 170, yFmt: v => fmt(v, v === 0 ? 0 : 1) })
      + tbl(['股利所屬年度', '現金股利', '股票股利', '合計', '當年 EPS', '現金發放率', '平均殖利率', '除息日'], ys.map(x => [String(x.y) + (x.parts > 1 ? ` <span class="tiny muted">（${x.parts} 次）</span>` : ''), fmt(x.cash, 2), x.stock ? fmt(x.stock, 2) : DASH, fmt(x.cash + x.stock, 2), x.eps != null ? fmt(x.eps, 2) : DASH, P1(x.payout), x.yield != null ? fmt(x.yield, 2) + '%' : DASH, esc(x.exDates.join('、') || DASH)]))
      + about('公司把賺到的錢發給股東的紀錄。', '平均殖利率 = 現金股利 ÷ 發放那一年的平均股價；現金發放率 = 現金股利 ÷ 當年 EPS。'); } },
  { id: 'e-report', g: 'fs', name: '電子書', r: c => reportFiles(c) },
  { id: 'earnings-calls', g: 'fs', name: '法說會', r: () => NA('法說會簡報放在公開資訊觀測站，但它不允許其他網站直接讀取（雲端連線會被擋）。可以點下面的連結直接去查。', `<p>${MOPS_LINK}</p>`) },
  // 獲利能力
  { id: 'profit-margin', g: 'profit', name: '利潤比率', r: c => qLines(c, { title: '利潤比率', sub: '單季', series: c.d.isFin ? [{ name: '稅前淨利率', k: 'ptm' }, { name: '稅後淨利率', k: 'nm' }] : [{ name: '毛利率', k: 'gm' }, { name: '營業利益率', k: 'om' }, { name: '稅前淨利率', k: 'ptm' }, { name: '稅後淨利率', k: 'nm' }] })
      + about('每 100 元營收能留下多少毛利、本業獲利和最後的淨利。毛利率反映產品競爭力，營業利益率反映本業經營效率。', '毛利 ÷ 營收、營業利益 ÷ 營收、稅前淨利 ÷ 營收、母公司淨利 ÷ 營收。') },
  { id: 'operating-expense-ratio', g: 'profit', name: '營業費用率拆解', r: c => qLines(c, { title: '營業費用率', sub: '單季', series: [{ name: '營業費用率', k: 'opexR' }] })
      + about('營業費用占營收的比例，越低代表管銷效率越好。', '營業費用 ÷ 營收。')
      + '<div class="sqna"><b>部分做不到</b><p class="small">財報狗會再拆成推銷、管理、研發費用。免費資料只提供營業費用總額，沒有這三項的明細，所以這裡只有總費用率。</p></div>' },
  { id: 'non-operating-income-to-profit-before-tax', g: 'profit', name: '業外佔稅前淨利比例', r: c => qBars(c, { title: '業外收支占稅前淨利比例', sub: '單季', k: 'nonopShare', name: '業外占比', extra: [['業外收支', x => yi(x.nonop)], ['稅前淨利', x => yi(x.pretax)]] })
      + about('獲利有多少來自本業以外（匯兌、投資、處分資產等）。占比長期偏高，代表獲利品質較不穩定。', '營業外收入及支出 ÷ 稅前淨利；稅前虧損的季度不計算。') },
  { id: 'roe-roa', g: 'profit', name: 'ROE / ROA', r: c => qLines(c, { title: 'ROE 與 ROA', sub: '近四季', series: [{ name: 'ROE', k: 'roe4' }, { name: 'ROA', k: 'roa4' }] })
      + about('ROE 是股東每投入 100 元一年能賺多少；ROA 是公司全部資產的獲利能力。巴菲特偏好 ROE 長期高於 15% 的公司。', 'ROE = 近四季母公司淨利 ÷ 平均母公司權益；ROA = 近四季稅後淨利 ÷ 平均總資產（期初與期末平均）。') },
  { id: 'du-pont-analysis', g: 'profit', name: '杜邦分析', r: c => qLines(c, { title: '杜邦分析 ROE', sub: '近四季', series: [{ name: 'ROE', k: 'dpRoe' }], rows: false, height: 180 })
      + qLines(c, { title: '稅後淨利率', sub: '近四季', series: [{ name: '稅後淨利率', k: 'dpNm' }], rows: false, height: 150 })
      + qLines(c, { title: '總資產週轉率', sub: '近四季營收 ÷ 平均總資產', series: [{ name: '總資產週轉率', k: 'dpAt' }], unit: '次', dec: 2, rows: false, height: 150 })
      + qLines(c, { title: '權益乘數', sub: '平均總資產 ÷ 平均股東權益', series: [{ name: '權益乘數', k: 'dpEm' }], unit: '倍', dec: 2, rows: false, height: 150, zero: false })
      + tbl(['季別', 'ROE', '稅後淨利率', '總資產週轉率', '權益乘數'], trim(c.qs, x => x.dpRoe != null).reverse().map(x => [qName(x), P1(x.dpRoe), P1(x.dpNm), X(x.dpAt, ' 次'), X(x.dpEm)]))
      + about('把 ROE 拆成三個來源：賺錢能力（淨利率）、資產運用效率（週轉率）和財務槓桿（權益乘數），看高 ROE 是靠本事還是靠借錢。', 'ROE = 稅後淨利率 × 總資產週轉率 × 權益乘數（此處用合併稅後淨利與總權益）。') },
  { id: 'turnover-ratio', g: 'profit', name: '經營週轉能力', r: c => qLines(c, { title: '經營週轉能力', sub: '單季年化', series: [{ name: '應收帳款週轉率', k: 'arT' }, { name: '存貨週轉率', k: 'invT' }, { name: '固定資產週轉率', k: 'ppeT' }, { name: '總資產週轉率', k: 'atT' }], unit: '次', dec: 2 })
      + about('一年內資產能「轉」幾次。應收帳款週轉率高代表收錢快，存貨週轉率高代表存貨賣得快。', '應收帳款週轉率 = 單季營收 × 4 ÷ 平均應收帳款；存貨週轉率 = 單季營業成本 × 4 ÷ 平均存貨；固定資產、總資產週轉率同理（平均為期初期末平均）。') },
  { id: 'turnover-days', g: 'profit', name: '營運週轉天數', r: c => qLines(c, { title: '營運週轉天數', sub: '單季年化', series: [{ name: '應收帳款收現天數', k: 'dso' }, { name: '存貨週轉天數', k: 'dio' }, { name: '營運週轉天數', k: 'opDays' }], unit: '天', dec: 0 })
      + about('從進貨、賣出到收回現金要花幾天。天數突然拉長，可能是存貨堆積或客戶延遲付款。', '應收帳款收現天數 = 365 ÷ 應收帳款週轉率；存貨週轉天數 = 365 ÷ 存貨週轉率；營運週轉天數 = 兩者相加。') },
  { id: 'current-contract-liabilities-difference-ratio', g: 'profit', name: '合約負債佔營收比例', r: c => qBars(c, { title: '合約負債占單季營收比例', sub: '期末', k: 'contractR', name: '合約負債／營收', extra: [['合約負債', x => yi(x.contract)]] })
      + about('合約負債是客戶先付的訂金，還沒出貨前記成負債。比例升高通常代表訂單增加、未來營收有支撐。', '期末合約負債 ÷ 當季營收。') },
  { id: 'dividend-payout-ratio', g: 'profit', name: '現金股利發放率', r: c => {
    const ys = c.d.dividends.filter(x => x.payout != null).slice(-12); if (!ys.length) return NONE;
    return H3('現金股利發放率', '依股利所屬年度') + svgBars({ labels: yLab(ys), values: ys.map(x => x.payout), tips: ys.map(x => `<b>${x.y} 年度</b><br>現金股利 ${fmt(x.cash, 2)} 元<br>EPS ${fmt(x.eps, 2)} 元<br>發放率 ${P1(x.payout)}`), yFmt: v => fmt(v, 0) + '%', height: 180 })
      + tbl(['年度', '現金股利', 'EPS', '發放率'], ys.slice().reverse().map(x => [String(x.y), fmt(x.cash, 2), fmt(x.eps, 2), P1(x.payout)]))
      + about('賺到的錢有多少以現金發給股東。發放率穩定代表股利政策明確；超過 100% 代表動用了以前的盈餘。', '該年度現金股利 ÷ 該年度 EPS。'); } },
  // 安全性
  { id: 'financial-structure-ratio', g: 'safety', name: '財務結構比率', r: c => qLines(c, { title: '負債比', sub: '期末', series: [{ name: '負債比', k: 'debt' }], rows: false, height: 180 })
      + qLines(c, { title: '長期資金占不動產廠房設備比率', sub: '期末', series: [{ name: '長期資金占固定資產比', k: 'ltFund', color: CAT[1] }], rows: false, height: 180 })
      + tbl(['季別', '負債比', '長期資金占固定資產比'], trim(c.qs, x => x.debt != null).reverse().map(x => [qName(x), P1(x.debt), P1(x.ltFund)]))
      + about('負債比是資產中有多少是借來的；長期資金占固定資產比大於 100% 代表廠房設備是用長期資金支應，沒有「以短支長」。', '負債比 = 總負債 ÷ 總資產；長期資金占比 =（股東權益 + 非流動負債）÷ 不動產廠房設備。') },
  { id: 'current-ratio-and-quick-ratio', g: 'safety', name: '流速動比率', r: c => qLines(c, { title: '流動比率與速動比率', sub: '期末', series: [{ name: '流動比率', k: 'curR' }, { name: '速動比率', k: 'quickR' }], dec: 0 })
      + about('短期償債能力。流動比率一般希望大於 200%、速動比率大於 100%（依產業不同）。', '流動比率 = 流動資產 ÷ 流動負債；速動比率 =（流動資產 − 存貨 − 預付款項）÷ 流動負債。') },
  { id: 'interest-coverage-ratio', g: 'safety', name: '利息保障倍數', r: c => qBars(c, { title: '利息保障倍數', sub: '近四季', k: 'intCov', name: '利息保障倍數', unit: '倍', dec: 1, extra: [['近四季利息費用', x => yi(x.intExp4)]] })
      + about('獲利是利息的幾倍，越高代表還息能力越好；沒有借款或利息費用為零的公司不會顯示。', '（近四季稅前淨利 + 利息費用）÷ 利息費用；利息費用取自現金流量表。') },
  { id: 'cash-flow-analysis', g: 'safety', name: '現金流量分析', r: c => qLines(c, { title: '現金流量分析', sub: '近四季營業現金流', series: [{ name: '營業現金流對流動負債比', k: 'cfoCurL' }, { name: '營業現金流對負債比', k: 'cfoLiab' }], dec: 0 })
      + about('營業現金流能不能支應負債。對流動負債比看短期週轉、對負債比看長期償債；長期下滑要留意營業現金流不足。', '近四季營業現金流 ÷ 期末流動負債（或總負債）。') },
  { id: 'operating-cash-flow-to-net-income-ratio', g: 'safety', name: '營業現金流對淨利比', r: c => qBars(c, { title: '營業現金流對淨利比', sub: '近四季', k: 'ocfNi', name: '現金流／淨利', dec: 0, extra: [['營業現金流', x => yi(x.cfo4)], ['稅後淨利', x => yi(x.netAll4)]] })
      + about('帳上的獲利有多少真的收到現金。長期低於 100%，可能是應收帳款或存貨堆積，獲利品質較差。', '近四季營業現金流 ÷ 近四季稅後淨利；淨利為負時不計算。') },
  { id: 'reinvestment-rate', g: 'safety', name: '盈餘再投資比率', r: c => qBars(c, { title: '盈餘再投資比率', sub: '近四年', k: 'reinvest', name: '盈再率', dec: 0 })
      + about('近四年賺的錢有多少又投入在長期資產上。財報狗的經驗法則：小於 80% 財務較穩健，80% 到 200% 要小心，大於 200% 較危險。', '（期末非流動資產 − 四年前非流動資產，皆不含遞延所得稅資產）÷ 近 16 季稅後淨利合計。財報狗未公開完整公式，本站算法可能略有差異。') },
  // 成長力
  { id: 'monthly-revenue-growth-rate', g: 'growth', name: '月營收成長率', r: c => {
    const m = trim(c.ms, x => x.yoy != null); if (!m.length) return NONE;
    return H3('月營收成長率', '與去年同期比較') + svgLines({ labels: mLab(m), series: [{ name: '單月年增', values: m.map(x => x.yoy) }, { name: '累計年增', values: m.map(x => x.cumYoy) }], tipFmt: i => `<b>${m[i].y}/${m[i].m}</b><br>單月年增 ${sgn(m[i].yoy, 1)}<br>累計年增 ${sgn(m[i].cumYoy, 1)}<br>月增 ${sgn(m[i].mom, 1)}` })
      + tbl(['月份', '月增率', '單月年增', '累計年增'], m.slice(-24).reverse().map(x => [`${x.y}/${String(x.m).padStart(2, '0')}`, PC(x.mom), PC(x.yoy), PC(x.cumYoy)]))
      + about('月營收和去年同月相比的變化；累計年增是今年到目前為止和去年同期相比，比單月穩定。'); } },
  { id: 'revenue-growth-rate', g: 'growth', name: '營收成長率', r: c => growth(c, '營收', 'rev') },
  { id: 'gross-profit-growth-rate', g: 'growth', name: '毛利成長率', r: c => growth(c, '毛利', 'gross') },
  { id: 'operating-income-growth-rate', g: 'growth', name: '營業利益成長率', r: c => growth(c, '營業利益', 'op') },
  { id: 'net-income-growth-rate', g: 'growth', name: '稅後淨利成長率', r: c => growth(c, '稅後淨利', 'net') },
  { id: 'eps-growth-rate', g: 'growth', name: '每股盈餘成長率', r: c => growth(c, '每股盈餘', 'eps') },
  { id: 'current-contract-liabilities-growth-rate', g: 'growth', name: '合約負債成長率', r: c => qLines(c, { title: '合約負債成長率', sub: '與去年同期比較', series: [{ name: '合約負債年增', k: 'contractYoy' }] })
      + about('客戶預付款（訂金）的年增率。合約負債成長，通常代表接單增加、未來營收有支撐。', '（期末合約負債 ÷ 去年同期 − 1）× 100%。') },
  // 價值評估
  { id: 'pe', g: 'value', name: '本益比評價', r: c => wMetric(c, { title: '本益比', sub: '每週收盤價 ÷ 當時已公布的近四季 EPS', k: 'pe', unit: ' 倍', what: '用多少年的獲利買這家公司。要和自己的歷史區間、同業一起比較才有意義。', formula: '收盤價 ÷ 近四季 EPS；EPS 依法定公布期限（Q1 5/15、Q2 8/14、Q3 11/14、Q4 隔年 3/31）才計入，近四季虧損時不計算。' }) },
  { id: 'pe-band', g: 'value', name: '本益比河流圖', r: c => { const r = c.river('pe');
    return bandItem(c, r, { title: '本益比河流圖', sub: '每週收盤價對照「近四季 EPS × 倍數」', tipExtra: p => `<br>近四季 EPS ${fmt(p.base, 2)} 元<br>本益比 ${fmt(p.close / p.base, 1)} 倍`, v: { name: '本益比', angle: '獲利', growth: '獲利成長' }, table: { title: '本益比河流圖數據', base: '近四季 EPS', mult: '本益比', multFmt: p => fmt(p.close / p.base, 1) + ' 倍' }, na: '近四季 EPS 為虧損，本益比沒有意義', summary: p => `目前本益比 <b>${fmt(p.close / p.base, 1)} 倍</b>（收盤 ${fmt(p.close, 2)} 元 ÷ 近四季 EPS ${fmt(p.base, 2)} 元）。近 ${c.range} 年本益比 ${fmt(r.min, 1)}–${fmt(r.max, 1)} 倍，中位數 ${fmt(r.med, 1)} 倍。`, what: '把股價放進「歷史本益比區間」裡看位置：靠近下緣相對便宜、靠近上緣相對昂貴。', formula: '每條線 = 當時近四季 EPS × 倍數；倍數依所選期間（近 3／5／10 年）本益比分布的第 5 到第 95 百分位自動決定，切換期間時會重算。' }); } },
  { id: 'pb', g: 'value', name: '股價淨值比評價', r: c => wMetric(c, { title: '股價淨值比', sub: '每週收盤價 ÷ 當時已公布的每股淨值', k: 'pb', unit: ' 倍', what: '股價是每股淨值的幾倍。適合評估獲利波動大的景氣循環股、金融股和資產股。', formula: '收盤價 ÷ 最近一季每股淨值（依法定公布期限計入）。' }) },
  { id: 'pb-band', g: 'value', name: '股價淨值比河流圖', r: c => { const r = c.river('pb');
    return bandItem(c, r, { title: '股價淨值比河流圖', sub: '每週收盤價對照「每股淨值 × 倍數」', tipExtra: p => `<br>每股淨值 ${fmt(p.base, 2)} 元<br>淨值比 ${fmt(p.close / p.base, 2)} 倍`, v: { name: '股價淨值比', angle: '淨值', growth: '獲利能力（ROE）' }, table: { title: '股價淨值比河流圖數據', base: '每股淨值', mult: '淨值比', multFmt: p => fmt(p.close / p.base, 2) + ' 倍' }, summary: p => `目前股價淨值比 <b>${fmt(p.close / p.base, 2)} 倍</b>（每股淨值 ${fmt(p.base, 2)} 元）。近 ${c.range} 年 ${fmt(r.min, 2)}–${fmt(r.max, 2)} 倍，中位數 ${fmt(r.med, 2)} 倍。`, what: '把股價放進歷史股價淨值比區間裡看位置。', formula: '每條線 = 當時每股淨值 × 倍數；倍數依所選期間分布的第 5 到第 95 百分位決定。' }); } },
  { id: 'dividend-yield', g: 'value', name: '現金股利殖利率', r: c => wMetric(c, { title: '現金股利殖利率', sub: '近一年除息的現金股利 ÷ 每週收盤價', k: 'dy', unit: '%', what: '用現在的股價買進，近一年發的現金股利相當於多少報酬。', formula: '除息日在過去 365 天內的現金股利合計 ÷ 收盤價。' }) },
  { id: 'average-dividend-yield', g: 'value', name: '平均現金股息殖利率', r: c => wMetric(c, { title: '平均現金股息殖利率', sub: '近五年平均現金股利 ÷ 每週收盤價', k: 'avgDy', unit: '%', what: '用五年平均股利計算殖利率，比只看一年穩定，是存股族常用的指標。', formula: '過去五年除息的現金股利合計 ÷ 5 ÷ 收盤價；上市未滿五年的公司會被低估。' }) },
  { id: 'average-dividend-yield-band', g: 'value', name: '平均現金股息河流圖', r: c => { const r = c.river('avgdiv');
    return bandItem(c, r, { title: '平均現金股息河流圖', sub: '每週收盤價對照「五年平均股息 ÷ 殖利率」', tipExtra: p => `<br>五年平均股息 ${fmt(p.base, 2)} 元<br>殖利率 ${fmt(p.base / p.close * 100, 2)}%`, v: { name: '平均現金股息', angle: '股利', growth: '配息能力', lab: l => '殖利率 ' + l }, table: { title: '平均現金股息河流圖數據', base: '五年平均股息', mult: '殖利率', multFmt: p => fmt(p.base / p.close * 100, 2) + '%' }, na: '近五年沒有發放現金股利', summary: p => `目前平均股息殖利率 <b>${fmt(p.base / p.close * 100, 2)}%</b>（五年平均現金股利 ${fmt(p.base, 2)} 元）。近 ${c.range} 年 ${fmt(r.min, 2)}%–${fmt(r.max, 2)}%。`, what: '線上標示的是殖利率：股價落在高殖利率的線（下方）附近相對便宜，落在低殖利率的線（上方）附近相對昂貴。', formula: '每條線 = 當時五年平均現金股利 ÷ 殖利率；殖利率依所選期間分布的第 5 到第 95 百分位決定。' }); } },
  // 董監與籌碼
  { id: 'broker-trading', g: 'chip', name: '分點籌碼動向', r: () => NA('分點券商的買賣資料，證交所與櫃買中心的查詢頁要先輸入驗證碼（本站不會繞過驗證碼），FinMind 的分點資料則只開放給付費贊助會員。') },
  { id: 'board-members-and-supervisors-shares-to-shares-outstanding-ratio', g: 'chip', name: '董監持股比例', r: c => ownHistory(c, { title: '董監持股比例', idx: 1, name: '董監持股比例', what: '董事、監察人合計持有的股數占發行股數的比例。董監持股高，經營者和股東利益較一致；持續下降要留意。' }) },
  { id: 'pledging-ratio-of-board-members-and-supervisors', g: 'chip', name: '董監持股質押比例', r: c => ownHistory(c, { title: '董監持股質押比例', idx: 2, name: '質押比例', what: '董監把持股拿去質押借錢的比例。質押比例高，股價大跌時可能被追繳、引發賣壓。' }) },
  { id: 'institutional', g: 'chip', name: '三大法人', extra: true, chips: true, r: c => chipsPane(c, 'inst') },
  { id: 'foreign-holding', g: 'chip', name: '外資持股比率', extra: true, chips: true, r: c => chipsPane(c, 'foreign') },
  { id: 'margin-trading', g: 'chip', name: '融資融券', extra: true, chips: true, r: c => chipsPane(c, 'margin') },
  // 關鍵指標
  { id: 'long-term-and-short-term-monthly-revenue-yoy', g: 'key', name: '長短期月營收年增率', r: c => {
    const m = trim(c.ms, x => x.m12Yoy != null); if (!m.length) return NONE;
    return H3('長短期營收年增率', '近 3 個月與近 12 個月') + svgLines({ labels: mLab(m), series: [{ name: '近 3 個月年增', values: m.map(x => x.m3Yoy) }, { name: '近 12 個月年增', values: m.map(x => x.m12Yoy) }], tipFmt: i => `<b>${m[i].y}/${m[i].m}</b><br>近 3 個月年增 ${sgn(m[i].m3Yoy, 1)}<br>近 12 個月年增 ${sgn(m[i].m12Yoy, 1)}` })
      + tbl(['月份', '近 3 個月年增', '近 12 個月年增', '短期減長期'], m.slice(-24).reverse().map(x => [`${x.y}/${String(x.m).padStart(2, '0')}`, PC(x.m3Yoy), PC(x.m12Yoy), x.m3Yoy != null && x.m12Yoy != null ? PCpt(x.m3Yoy - x.m12Yoy) : DASH]))
      + about('短期（3 個月）營收成長高於長期（12 個月），代表營收動能轉強；反之代表轉弱。', '近 3（或 12）個月營收合計 ÷ 去年同期合計 − 1。'); } },
  { id: 'average-long-term-and-short-term-monthly-revenue', g: 'key', name: '長短期月營收平均值', r: c => {
    const m = trim(c.ms, x => x.m12 != null); if (!m.length) return NONE;
    return H3('長短期月營收平均', '單位：億元') + svgLines({ labels: mLab(m), series: [{ name: '單月營收', color: SC.axis, values: m.map(x => x.rev / 1e8) }, { name: '3 個月平均', color: CAT[1], values: m.map(x => x.m3 / 1e8) }, { name: '12 個月平均', color: CAT[0], values: m.map(x => x.m12 / 1e8) }], tipFmt: i => `<b>${m[i].y}/${m[i].m}</b><br>單月 ${yi(m[i].rev)}<br>3 個月平均 ${yi(m[i].m3)}<br>12 個月平均 ${yi(m[i].m12)}`, yFmt: v => fmt(v, v < 10 && v % 1 ? 1 : 0) })
      + tbl(['月份', '單月營收', '3 個月平均', '12 個月平均'], m.slice(-24).reverse().map(x => [`${x.y}/${String(x.m).padStart(2, '0')}`, yi(x.rev), yi(x.m3), yi(x.m12)]))
      + about('像股價均線一樣看營收：3 個月平均線向上穿越 12 個月平均線，代表營收趨勢轉強。'); } },
  { id: 'croic', g: 'key', name: '自由現金流報酬率', r: c => qBars(c, { title: '自由現金流報酬率（CROIC）', sub: '近四季', k: 'croic', name: 'CROIC', extra: [['近四季自由現金流', x => yi(x.fcf4)]] })
      + about('公司投入的每一塊長期資本，每年能產生多少自由現金流。長期維持在 10% 以上是好生意的特徵。', '近四季（營業現金流 − 資本支出）÷（股東權益 + 非流動負債）。') },
  { id: 'piotroski-f-score', g: 'key', name: 'Piotroski F 分數', r: c => {
    const qs = trim(c.qs, x => x.fScore != null).filter(x => x.fScore != null); if (!qs.length) return NONE; const last = qs.at(-1);
    return H3('Piotroski F 分數', '近四季與一年前比較，滿分 9 分') + svgBars({ labels: qLab(qs), values: qs.map(x => x.fScore), tips: qs.map(x => `<b>${qName(x)}</b><br>F 分數 ${x.fScore} / 9`), yFmt: v => fmt(v, 0), height: 170 })
      + H3(`${qName(last)} 逐項檢查`, `${last.fScore} / 9 分`, 1) + tbl(['檢查項目', '結果'], last.fTests.map(([n, ok]) => [n, ok == null ? '<span class="muted">資料不足</span>' : ok ? '<b>✓ 得分</b>' : '<span class="muted">✗ 未得分</span>']))
      + about('史丹佛教授 Piotroski 用 9 個簡單條件檢查獲利、財務槓桿與營運效率是否在改善。8–9 分為財務體質好轉，0–2 分要特別小心。', '每項符合得 1 分；資料不足的項目不計分（少於 7 項有資料時不顯示分數）。'); } },
  { id: 'financial-borrowing', g: 'key', name: '長短期金融借款', r: c => qLines(c, { title: '金融借款占總資產比', sub: '期末', series: [{ name: '金融借款比', k: 'borrowR' }], rows: false, height: 180 })
      + tbl(['季別', '借款占比', '短期借款', '一年內到期長期負債', '應付公司債', '長期借款'], trim(c.qs, x => x.borrowR != null).reverse().map(x => [qName(x), P1(x.borrowR), yi(x.stb), yi(x.ltcp), yi(x.bonds), yi(x.ltb)]))
      + about('向銀行或債券市場借的錢占總資產多少（不含應付帳款等營運負債）。財報狗的經驗法則：理想不超過 40%，30% 以下較穩健。', '（短期借款 + 應付短期票券 + 一年內到期長期負債 + 應付公司債 + 長期借款）÷ 總資產。') },
  { id: 'cash-conversion-cycle', g: 'key', name: '現金週轉循環', r: c => qLines(c, { title: '現金週轉循環', sub: '單季年化，單位：天', series: [{ name: '應收帳款天數', k: 'dso' }, { name: '存貨天數', k: 'dio' }, { name: '應付帳款天數', k: 'dpo' }, { name: '現金週轉天數', k: 'ccc' }], unit: '天', dec: 0 })
      + about('從付錢給供應商到向客戶收回現金，中間要墊多少天的錢。天數越短（甚至為負）代表對上下游越有議價能力。', '應收帳款天數 + 存貨天數 − 應付帳款天數；應付帳款天數 = 365 × 平均應付帳款 ÷（單季營業成本 × 4）。') },
  { id: 'peter-lynch-valuation', g: 'key', name: '彼得林區評價', r: c => { const r = c.river('lynch');
    return bandItem(c, r, { title: '彼得林區評價', sub: '每週收盤價對照「EPS 成長率 × 近四季 EPS」', tipExtra: p => `<br>近三年 EPS 年化成長 ${fmt(p.g, 1)}%<br>本益比 ${fmt(p.close / p.eps4, 1)} 倍`, v: { lead: '目前股價位於彼得林區', custom: idx => ({ title: ['低於便宜價', '便宜到合理之間', '合理到昂貴之間', '高於昂貴價'][idx + 1], text: '依彼得林區「本益比約等於獲利成長率」的經驗法則，股價低於便宜價代表相對成長性來說很便宜，高於昂貴價代表很貴。成長率會變動，請搭配本益比河流圖一起看。' }) }, na: 'EPS 沒有成長或為虧損，模型不適用', summary: p => `目前近三年 EPS 年化成長率 ${fmt(p.g, 1)}%，彼得林區合理價約 <b>${fmt(p.bands[1], 1)} 元</b>（本益比 ${fmt(p.g, 1)} 倍），便宜價 ${fmt(p.bands[0], 1)} 元、昂貴價 ${fmt(p.bands[2], 1)} 元。`, what: '彼得林區認為合理的本益比約等於獲利成長率：本益比只有成長率一半時很便宜，是成長率兩倍時很貴。這是模型試算，不是買賣建議。', formula: '成長率 = 近四季 EPS 與三年前近四季 EPS 的年化成長率（超過 30% 以 30% 計）；便宜／合理／昂貴價 = 近四季 EPS × 成長率 × 0.5／1／2。' }); } },
  { id: 'dividend-discount-valuation', g: 'key', name: '股利折現評價', r: c => { const r = c.river('ddm');
    return bandItem(c, r, { title: '股利折現評價', sub: '每週收盤價對照不同折現率回推的股價', tipExtra: p => `<br>近三年平均股利 ${fmt(p.base, 2)} 元<br>隱含折現率 ${fmt(p.implied, 1)}%`, na: '近三年沒有發放現金股利', summary: p => `以近三年平均現金股利 ${fmt(p.base, 2)} 元、永續成長 2% 計算，目前股價隱含的折現率（預期報酬率）約 <b>${fmt(p.implied, 1)}%</b>。`, what: '假設公司未來每年發的股利以固定速度成長，把未來所有股利折算成現值。股價落在折現率高的線附近，代表用現在價格買進的預期報酬較高。這是模型試算，不是買賣建議。', formula: '股價 = 平均股利 ×（1 + g）÷（折現率 − g），g = 2%；隱含折現率 = 平均股利 ×（1 + g）÷ 股價 + g。' }); } },
  { id: 'dcf-valuation', g: 'key', name: '現金流折現評價', r: c => { const r = c.river('dcf');
    return bandItem(c, r, { title: '現金流折現評價', sub: '每週收盤價對照不同折現率回推的股價', tipExtra: p => `<br>近三年平均每股自由現金流 ${fmt(p.base, 2)} 元<br>隱含折現率 ${fmt(p.implied, 1)}%`, na: '近三年自由現金流為負', summary: p => `以近三年平均每股自由現金流 ${fmt(p.base, 2)} 元、永續成長 2% 計算，目前股價隱含的折現率約 <b>${fmt(p.implied, 1)}%</b>。`, what: '和股利折現相同的概念，但改用公司實際產生的自由現金流（不論有沒有發出來）。這是簡化的永續成長模型試算，不是買賣建議。', formula: '股價 = 每股自由現金流 ×（1 + g）÷（折現率 − g），g = 2%；每股自由現金流 = 近 12 季自由現金流 ÷ 3 ÷ 流通股數（股本 ÷ 10）。' }); } },
  { id: 'majority-shareholders-share-ratio', g: 'key', name: '大股東持股比率', r: c => {
    const t = c.d.own?.tdcc, h = (t?.history || []).filter(r => r[1] != null), ins = c.d.own?.insider;
    if (!h.length && ins?.majorPct == null) return '<p class="muted">目前沒有這檔股票的集保或大股東申報資料。</p>';
    const chart = h.length >= 3 ? svgLines({ labels: h.map((r, i) => i === 0 || i === h.length - 1 ? r[0].slice(5) : ''), series: [{ name: '千張大戶持股', values: h.map(r => r[1]) }], tipFmt: i => `<b>${h[i][0]}</b><br>持股 1000 張以上 ${P1(h[i][1])}<br>總股東 ${fmt(h[i][2], 0)} 人`, yFmt: v => fmt(v, v % 1 ? 1 : 0) + '%', zero: false, height: 180 }) : '';
    return H3('大股東持股比率', '集保戶股權分散表，每週') + chart
      + `<div class="vgrid" style="margin:8px 0">${h.length ? `<div class="vitem"><span class="tiny muted">千張大戶持股（${esc(h.at(-1)[0])}）</span><b>${P1(h.at(-1)[1])}</b></div><div class="vitem"><span class="tiny muted">總股東人數</span><b>${fmt(h.at(-1)[2], 0)} 人</b></div>` : ''}${ins?.majorPct != null ? `<div class="vitem"><span class="tiny muted">持股 10% 以上大股東（${esc(ins.month || '')}）</span><b>${P1(ins.majorPct)}</b></div>` : ''}</div>`
      + (h.length ? tbl(['週別', '千張大戶持股', '總股東人數'], h.slice().reverse().slice(0, 20).map(r => [r[0], P1(r[1]), fmt(r[2], 0)])) : '')
      + about('持股 1000 張以上的大戶合計持股比例。大戶比例上升、總股東人數下降，代表籌碼往少數人集中。')
      + '<div class="tiny muted">集保結算所的公開資料只有最新一週，本站每週收集並累積歷史；FinMind 的完整歷史分散表要付費會員。</div>'; } },
  // 產品組合
  ...[['product-revenue', '產品組合營收'], ['product-revenue-growth', '產品組合營收成長率'], ['sales-region-revenue', '銷貨地區'], ['supplier-amount', '供應商'], ['customer-amount', '客戶']].map(([id, name]) => ({ id, g: 'product', name, r: () => NA(PRODUCT_WHY) })),
];
const ITEM = Object.fromEntries(ITEMS.map(x => [x.id, x]));
const NOFIN = new Set(['turnover-ratio', 'turnover-days', 'current-contract-liabilities-difference-ratio', 'current-ratio-and-quick-ratio', 'interest-coverage-ratio', 'cash-flow-analysis', 'operating-cash-flow-to-net-income-ratio', 'reinvestment-rate', 'gross-profit-growth-rate', 'operating-income-growth-rate', 'current-contract-liabilities-growth-rate', 'croic', 'piotroski-f-score', 'financial-borrowing', 'cash-conversion-cycle', 'dcf-valuation', 'operating-expense-ratio']);
const NORANGE = new Set(['e-report', 'earnings-calls', 'broker-trading', 'institutional', 'foreign-holding', 'margin-trading', 'dividend-policy', 'dividend-payout-ratio', 'board-members-and-supervisors-shares-to-shares-outstanding-ratio', 'pledging-ratio-of-board-members-and-supervisors', 'majority-shareholders-share-ratio']);
const ALIAS = { rev: 'monthly-revenue', margin: 'profit-margin', river: 'pe-band', div: 'dividend-policy', q: 'income-statement', y: 'income-statement' };

/* ---------- 頁面 ---------- */
const StockPage = {
  code: null, item: 'monthly-revenue', group: null, range: 5, per: 'q', cache: new Map(), stocks: null, state: null, chipErr: null,
  hash() { return `stock/${this.code}${this.item && this.item !== 'monthly-revenue' ? '/' + this.item : ''}`; },
  setItem(id) { this.item = ITEM[ALIAS[id] || id] ? (ALIAS[id] || id) : 'monthly-revenue'; },
  async list() { if (!this.stocks) this.stocks = await api('/api/stocks').catch(() => []); return this.stocks; },
  async open(code) {
    ChartTip.init();
    await this.list();
    if (code) this.code = code;
    this.render();
    if (this.code) this.load(this.code);
  },
  resolve(q) {
    q = String(q || '').trim(); if (!q) return null;
    const code = q.split(/\s+/)[0];
    const s = this.stocks || [];
    return (s.find(x => x[0] === code) || s.find(x => x[1] === q) || s.find(x => x[1].includes(q)) || s.find(x => x[0].startsWith(code)))?.[0] || (/^\d{4,6}[A-Z]?$/.test(code) ? code : null);
  },
  async fm(ds, code, start) {
    const r = await fetch(`${FINMIND}?dataset=${ds}&data_id=${encodeURIComponent(code)}&start_date=${start}`);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || (j.status && j.status !== 200)) throw new Error(/limit|upper/i.test(j.msg || '') ? 'FinMind 這小時的查詢次數已用完，請一小時後再試' : `FinMind 回應錯誤（${j.msg || r.status}）`);
    return j.data || [];
  },
  async load(code) {
    this.state = { loading: true }; this.chipErr = null; this.renderBody();
    try {
      let d = this.cache.get(code);
      if (!d) {
        const [fin, bs, cf, rev, price, div, own] = await Promise.all([
          this.fm('TaiwanStockFinancialStatements', code, '2011-01-01'),
          this.fm('TaiwanStockBalanceSheet', code, '2011-01-01').catch(() => []),
          this.fm('TaiwanStockCashFlowsStatement', code, '2011-01-01').catch(() => []),
          this.fm('TaiwanStockMonthRevenue', code, yearsAgo(11)),
          this.fm('TaiwanStockPrice', code, yearsAgo(10)),
          this.fm('TaiwanStockDividend', code, '2005-01-01').catch(() => []),
          api(`/api/fundamentals/stock?code=${encodeURIComponent(code)}`).catch(() => null),
        ]);
        d = StockData.build({ fin, bs, cf, rev, price, div, own });
        d.own = own;
        this.cache.set(code, d);
      }
      if (this.code !== code) return;
      this.state = { data: d };
    } catch (e) { this.state = { error: e.message || String(e) }; }
    this.renderBody();
  },
  async loadChips(code) {
    const d = this.cache.get(code); if (!d || d.chips || d.chipsLoading) return;
    d.chipsLoading = true;
    try {
      const [inst, margin, share] = await Promise.all([this.fm('TaiwanStockInstitutionalInvestorsBuySell', code, yearsAgo(1)), this.fm('TaiwanStockMarginPurchaseShortSale', code, yearsAgo(1)), this.fm('TaiwanStockShareholding', code, yearsAgo(3))]);
      d.chips = StockData.chips(inst, margin, share);
    } catch (e) { this.chipErr = e.message || String(e); }
    d.chipsLoading = false;
    if (this.code === code) this.renderPane();
  },
  go(code) { if (!code) return; this.code = code; history.replaceState(null, '', '#' + this.hash()); this.render(); this.load(code); },
  /* ---------- 追蹤清單（和「個股動態」共用同一份，存在這台裝置的瀏覽器） ---------- */
  wsort: null, wtimer: null,
  watchOpen() { const v = localStorage.getItem('radar.watchOpen'); return v === '1' ? true : v === '0' ? false : !this.code; },
  async watchData(force) {
    if (!force && this.wd && Date.now() - this.wd.t < 60000) return this.wd;
    const [mk, fu, fe] = await Promise.all([api('/api/market?m=TW&period=day').catch(() => null), api('/api/fundamentals').catch(() => null), api('/api/feed').catch(() => null)]);
    const price = new Map(); for (const sec of mk?.sectors || []) for (const r of sec.members || []) price.set(r.code, r);
    const fund = new Map((fu?.rows || []).map(r => [r.code, r]));
    const last = new Map(); for (const e of fe?.events || []) { if (!e.c) continue; const o = last.get(e.c); if (!o || `${e.d} ${e.t || ''}` > `${o.d} ${o.t || ''}`) last.set(e.c, e); }
    this.wd = { t: Date.now(), price, fund, last, kinds: fe?.kinds || {}, basis: mk?.priceBasis || '', time: mk?.sourceTime || null };
    return this.wd;
  },
  async renderWatch(force) {
    const box = $('sqWatchBox'); if (!box) return;
    const list = Watch.list(), open = this.watchOpen();
    const head = `<div class="row spread" style="flex-wrap:wrap;gap:8px"><h3 style="margin:0">⭐ 我的追蹤清單 <span class="muted small">${list.length} 檔 · 和「個股動態」共用</span></h3>
      <div class="row" style="gap:6px;flex-wrap:wrap"><form id="sqWAdd" class="row" style="gap:6px"><input id="sqWAddQ" list="sqList" placeholder="輸入代號或名稱加入" autocomplete="off" style="width:200px"><button type="submit">加入</button></form>${list.length ? `<button id="sqWToggle">${open ? '收合' : '展開'}</button>` : ''}</div></div>`;
    if (!list.length) { box.innerHTML = `<div class="card">${head}<p class="muted small" style="margin:8px 0 0">還沒有追蹤的股票。查詢個股後按「☆ 加入追蹤」，或在右邊輸入代號加入。</p></div>`; this.bindWatch(); return; }
    if (!this.wd || force) box.innerHTML = `<div class="card">${head}<p class="muted small">讀取股價與最新資料中…</p></div>`;
    const wd = await this.watchData(force);
    const info = new Map((this.stocks || []).map(x => [x[0], x]));
    const rows = list.map((code, i) => { const p = wd.price.get(code), f = wd.fund.get(code), e = wd.last.get(code); return { code, i, name: p?.name || f?.name || info.get(code)?.[1] || code, sector: f?.sector || p?.sector || info.get(code)?.[2] || '', price: p?.price ?? null, chg: p?.dayChange ?? null, f, e }; });
    const keyOf = { chg: r => r.chg, yoy: r => r.f?.yoy, pe: r => r.f?.pe, dy: r => r.f?.dy, f1: r => r.f?.f1, ev: r => r.e ? `${r.e.d} ${r.e.t || ''}` : null };
    if (this.wsort && keyOf[this.wsort.k]) { const k = keyOf[this.wsort.k], dir = this.wsort.dir; rows.sort((a, b) => { const x = k(a), y = k(b); if (x == null && y == null) return a.i - b.i; if (x == null) return 1; if (y == null) return -1; return (x > y ? 1 : x < y ? -1 : 0) * dir; }); }
    let body;
    if (open) {
      const th = (k, l) => k ? `<th class="sortable" data-wsort="${k}">${l}${this.wsort?.k === k ? (this.wsort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>` : `<th>${l}</th>`;
      const streak = f => f?.yoyStreak >= 2 ? `・連 ${f.yoyStreak} 月年增` : '';
      body = `<div class="scroll"><table class="mini wide sqwatch"><thead><tr><th class="l">股票</th>${th(null, '股價')}${th('chg', '漲跌')}${th('yoy', '月營收年增')}${th('pe', '本益比')}${th('dy', '殖利率')}${th('f1', '外資／投信')}${th('ev', '最新動態').replace('<th ', '<th style="text-align:left" ')}<th></th></tr></thead><tbody>${rows.map(r => `<tr data-wgo="${esc(r.code)}">
        <td class="l"><b>${esc(r.name)}</b> <span class="muted">${esc(r.code)}</span><br><span class="tiny muted">${esc(r.sector)}</span></td>
        <td class="num">${r.price != null ? fmt(r.price, 2) : DASH}</td>
        <td class="num"><span class="${cls(r.chg)}">${sgn(r.chg)}</span></td>
        <td class="num">${r.f?.yoy != null ? `<span class="${cls(r.f.yoy)}">${sgn(r.f.yoy, 1)}</span><br><span class="tiny muted">${r.f.revMonth ? Number(r.f.revMonth.slice(5)) + ' 月' : ''}${streak(r.f)}</span>` : DASH}</td>
        <td class="num">${r.f?.pe != null ? fmt(r.f.pe, 1) + ' 倍' : DASH}${r.f?.pePct != null ? `<br><span class="tiny muted">比近兩年 ${fmt(100 - r.f.pePct, 0)}% 時間便宜</span>` : ''}</td>
        <td class="num">${r.f?.dy != null ? fmt(r.f.dy, 2) + '%' : DASH}</td>
        <td class="num">${r.f ? `${PCn(r.f.f1)}／${PCn(r.f.t1)}<br><span class="tiny muted">張，最近一日</span>` : DASH}</td>
        <td class="l sqwev">${r.e ? `<span class="tiny muted">${esc(r.e.d.slice(5))}・${esc(wd.kinds[r.e.k] || r.e.k)}</span><br>${esc(String(r.e.h || '').slice(0, 42))}${String(r.e.h || '').length > 42 ? '…' : ''}` : '<span class="muted">—</span>'}</td>
        <td><button class="sqwdel" data-wdel="${esc(r.code)}" title="取消追蹤">✕</button></td></tr>`).join('')}</tbody></table></div>
        <div class="tiny muted" style="margin-top:6px">點一列看完整財報；點欄位標題排序。股價：${esc(wd.basis || '最近收盤')}${wd.time ? `（${esc(tFmt(wd.time, 'Asia/Taipei'))}）` : ''}；營收、本益比、法人為最近一次排程資料；最新動態取自「個股動態」。</div>`;
    } else {
      body = `<div class="sqwchips">${rows.map(r => `<button data-wgo="${esc(r.code)}" class="${r.code === this.code ? 'on' : ''}">${esc(r.name)} <span class="${cls(r.chg)}">${r.chg != null ? sgn(r.chg) : ''}</span></button>`).join('')}</div>`;
    }
    box.innerHTML = `<div class="card">${head}<div style="margin-top:8px">${body}</div></div>`;
    this.bindWatch();
    if (!this.wtimer) this.wtimer = setInterval(() => { const v = $('viewStock'); if (v && !v.classList.contains('hidden') && !document.hidden && Watch.list().length) this.renderWatch(); }, 60000);
  },
  bindWatch() {
    const box = $('sqWatchBox'); if (!box) return;
    const t = $('sqWToggle'); if (t) t.onclick = () => { localStorage.setItem('radar.watchOpen', this.watchOpen() ? '0' : '1'); this.renderWatch(); };
    const f = $('sqWAdd'); if (f) f.onsubmit = e => { e.preventDefault(); const c = this.resolve($('sqWAddQ').value); if (!c) { $('sqWAddQ').value = ''; $('sqWAddQ').placeholder = '找不到這檔股票'; return; } if (!Watch.has(c)) Watch.toggle(c); this.renderWatch(); this.syncWatchBtn(); };
    box.querySelectorAll('[data-wdel]').forEach(b => b.onclick = e => { e.stopPropagation(); Watch.toggle(b.dataset.wdel); this.renderWatch(); this.syncWatchBtn(); });
    box.querySelectorAll('[data-wsort]').forEach(h => h.onclick = () => { const k = h.dataset.wsort; this.wsort = this.wsort?.k === k ? (this.wsort.dir < 0 ? { k, dir: 1 } : null) : { k, dir: -1 }; this.renderWatch(); });
    box.querySelectorAll('[data-wgo]').forEach(r => r.onclick = () => { const c = r.dataset.wgo; if (c === this.code) { $('sqBody')?.scrollIntoView({ behavior: 'smooth' }); return; } this.go(c); });
  },
  syncWatchBtn() { const w = $('sqWatch'); if (w && this.code) { const on = Watch.has(this.code); w.classList.toggle('on', on); w.textContent = on ? '★ 已追蹤' : '☆ 加入追蹤'; } },
  render() {
    const el = $('viewStock'), s = this.stocks || [];
    el.innerHTML = `<div class="card"><div class="row spread" style="flex-wrap:wrap;gap:8px"><h2>個股查詢</h2>
      <form id="sqForm" class="row" style="gap:6px;flex:1;max-width:520px"><input id="sqInput" list="sqList" placeholder="輸入股票代號或公司名稱，例如 2330 或 台積電" autocomplete="off" style="flex:1"><button type="submit">查詢</button></form>
      <datalist id="sqList">${s.map(([c, n]) => `<option value="${esc(c)} ${esc(n)}">`).join('')}</datalist></div>
      <div class="tiny muted" style="margin-top:4px">歷史財報、月營收、股價、股利與籌碼由 FinMind 開放資料提供（整理自公開資訊觀測站、證交所、櫃買中心），在你的瀏覽器直接讀取；每台裝置每小時約可查 40 檔。</div></div>
      <div id="sqWatchBox"></div><div id="sqBody"></div>`;
    this.renderWatch();
    $('sqForm').onsubmit = e => { e.preventDefault(); const c = this.resolve($('sqInput').value); if (!c) { $('sqInput').value = ''; $('sqInput').placeholder = '找不到，請輸入台股代號或公司名稱'; return; } $('sqInput').value = ''; this.go(c); };
    this.renderBody();
  },
  renderBody() {
    const el = $('sqBody'); if (!el) return;
    if (!this.code) { el.innerHTML = `<div class="card muted">輸入代號或名稱開始查詢。也可以在任何個股面板按「📊 完整財報」。</div>`; return; }
    const st = this.state || {};
    const info = (this.stocks || []).find(x => x[0] === this.code);
    const head = `<h2 style="margin:0">${esc(info?.[1] || this.code)} <span class="muted small">${esc(this.code)}${info ? ` · ${esc(info[2])} · ${info[3] === 'otc' ? '上櫃' : '上市'}` : ''}</span></h2>`;
    if (st.loading) { el.innerHTML = `<div class="card">${head}<p class="muted">讀取歷史資料中…</p></div>`; return; }
    if (st.error) { el.innerHTML = `<div class="card">${head}<p>讀取失敗：${esc(st.error)}</p><button id="sqRetry">重試</button></div>`; $('sqRetry').onclick = () => { this.cache.delete(this.code); this.load(this.code); }; return; }
    const d = st.data; if (!d) { el.innerHTML = ''; return; }
    const k = d.key;
    const kv = (l, v, sub, go) => go ? `<button type="button" class="stat sqkpi" data-goto="${go}" title="看${esc(l)}的歷史"><span class="small muted">${l} ›</span><b>${v}</b>${sub ? `<span class="tiny muted">${sub}</span>` : ''}</button>` : `<div class="stat"><span class="small muted">${l}</span><b>${v}</b>${sub ? `<span class="tiny muted">${sub}</span>` : ''}</div>`;
    el.innerHTML = `<div class="card"><div class="row spread" style="flex-wrap:wrap;gap:8px">${head}<div class="row" style="gap:6px">${typeof Watch !== 'undefined' ? `<button class="fwatch ${Watch.has(this.code) ? 'on' : ''}" id="sqWatch">${Watch.has(this.code) ? '★ 已追蹤' : '☆ 加入追蹤'}</button>` : ''}<button id="sqDrawer">即時面板</button></div></div>
      <div class="sgrid" style="margin-top:10px">
        ${kv('收盤價', k.close != null ? fmt(k.close, 2) : DASH, k.closeDate ? `${esc(k.closeDate)}${k.chg != null ? ` <span class="${cls(k.chg)}">${sgn(k.chg)}</span>` : ''}` : '')}
        ${kv('本益比', k.pe != null ? fmt(k.pe, 2) + ' 倍' : DASH, '收盤價 ÷ 近四季 EPS', 'pe-band')}
        ${kv('股價淨值比', k.pb != null ? fmt(k.pb, 2) + ' 倍' : DASH, k.nav != null ? `每股淨值 ${fmt(k.nav, 2)} 元` : '', 'pb-band')}
        ${kv('殖利率', k.dy != null ? fmt(k.dy, 2) + '%' : DASH, k.cash1y != null ? `近一年現金股利 ${fmt(k.cash1y, 2)} 元` : '', 'dividend-yield')}
        ${kv('近四季 EPS', k.eps4 != null ? fmt(k.eps4, 2) + ' 元' : DASH, k.eps4Prev != null ? `前一年同期 ${fmt(k.eps4Prev, 2)} 元` : '', 'eps')}
        ${kv('近四季 ROE', k.roe4 != null ? fmt(k.roe4, 1) + '%' : DASH, '近四季淨利 ÷ 平均權益', 'roe-roa')}
        ${kv(`${k.revLabel || '最新'}營收年增`, k.revYoy != null ? `<span class="${cls(k.revYoy)}">${sgn(k.revYoy, 1)}</span>` : DASH, k.rev != null ? yi(k.rev) + '元' : '', 'monthly-revenue')}
        ${kv('最新一季毛利率', k.gm != null ? fmt(k.gm, 1) + '%' : DASH, k.season || '', 'profit-margin')}
      </div>
      ${d.highlights.length ? `<ul class="sqhl">${d.highlights.map(h => `<li>${h}</li>`).join('')}</ul>` : ''}</div>
      <div class="card" id="sqAnalysis"></div>`;
    const w = $('sqWatch'); if (w) w.onclick = () => { const on = Watch.toggle(this.code); w.classList.toggle('on', on); w.textContent = on ? '★ 已追蹤' : '☆ 加入追蹤'; this.renderWatch(); };
    $('sqDrawer').onclick = () => openStock('TW', this.code);
    el.querySelectorAll('[data-goto]').forEach(b => b.onclick = () => { this.item = b.dataset.goto; this.group = null; history.replaceState(null, '', '#' + this.hash()); this.renderPane(); $('sqAnalysis').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    $('sqAnalysis').onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.g) { this.group = b.dataset.g; this.item = ITEMS.find(x => x.g === b.dataset.g || x.also?.includes(b.dataset.g)).id; }
      else if (b.dataset.item) this.item = b.dataset.item;
      else if (b.dataset.range) this.range = Number(b.dataset.range);
      else if (b.dataset.per) this.per = b.dataset.per;
      else return;
      history.replaceState(null, '', '#' + this.hash());
      this.renderPane();
    };
    this.renderPane();
  },
  renderPane() {
    const box = $('sqAnalysis'), d = this.state?.data; if (!box || !d) return;
    const it = ITEM[this.item] || ITEMS[0];
    const grp = this.group && (it.g === this.group || it.also?.includes(this.group)) ? this.group : it.g;
    const sub = ITEMS.filter(x => x.g === grp || x.also?.includes(grp));
    const n = this.range;
    const c = { d, range: n, per: this.per, code: this.code, chipErr: this.chipErr, qs: d.quarters.slice(-n * 4), ys: d.years.slice(-Math.max(n, 6)), ms: d.months.slice(-n * 12), ws: d.weeks.slice(-n * 52) };
    c.river = kind => { d.rc = d.rc || {}; if (!d.rc[n]) d.rc[n] = StockData.rivers(c.ws); return d.rc[n][kind]; }; // 倍數線依所選期間（近 3／5／10 年）重算
    if (it.chips && !d.chips && !this.chipErr) this.loadChips(this.code);
    const ranged = it.g !== 'product' && !NORANGE.has(it.id);
    let html;
    try { html = d.isFin && NOFIN.has(it.id) ? '<p class="muted">金融業（銀行、保險、證券）的財報結構和一般公司不同，沒有存貨、流動資產等科目，現金流量也包含存放款與保險資金進出，所以這項指標不適用。</p>' : it.r(c); } catch (e) { console.error(e); html = `<p class="muted">這一項計算時出錯：${esc(e.message)}</p>`; }
    box.innerHTML = `<div class="tabs sqgroups">${GROUPS.map(([g, l]) => `<button data-g="${g}" class="${grp === g ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="sqsub">${sub.map(x => `<button data-item="${x.id}" class="${x.id === it.id ? 'on' : ''}">${esc(x.name)}${x.extra ? ' <span class="tiny">＋</span>' : ''}</button>`).join('')}</div>
      ${ranged ? `<div class="tabs sqrange">${[[3, '近 3 年'], [5, '近 5 年'], [10, '近 10 年']].map(([v, l]) => `<button data-range="${v}" class="${n === v ? 'on' : ''}">${l}</button>`).join('')}</div>` : ''}
      <div class="sqpane">${html}</div>`;
  },
};
// 測試用：讓 Node 可以直接載入資料整理邏輯
if (typeof module !== 'undefined' && module.exports) module.exports = { StockData, ITEMS, GROUPS, reportRows };
if (typeof window !== 'undefined') window.StockPage = StockPage;
})();
