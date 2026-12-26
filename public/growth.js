'use strict';
/* ---------- 成長股名單（每晚更新） ---------- */
const Growth = {
  data: null, cols: { growth: '成長', momentum: '動能', inst: '法人', tech: '技術', value: '估值' },
  async open() { if (!this.data || this.data.error) { $('viewGrowth').innerHTML = '<div class="card muted">載入中…</div>'; this.data = await api('/api/growth').catch(e => ({ error: e.message })); } this.render(); },
  bars(s) { return s ? `<span class="gbars" title="${Object.entries(this.cols).map(([k, l]) => `${l} ${s[k]}`).join('、')}">${Object.keys(this.cols).map(k => `<i><b style="height:${Math.max(4, s[k])}%"></b></i>`).join('')}</span>` : DASH; },
  status(r) {
    if (r.ready) return this.data.market.ok ? '<span class="badge ok">在進場範圍</span>' : '<span class="badge" title="個股位置符合，但加權指數在季線下">位置符合，等大盤</span>';
    if (r.dist == null) return DASH;
    return `<span class="badge${r.dist <= 0 ? ' warn' : ''}">${r.dist <= 0 ? '在季線下' : r.dist > this.data.rules.entryDist ? '離季線太遠，等拉回' : '季線未翻揚'}</span>`;
  },
  table(rows, list) {
    const p = (n, d = 1) => `<td class="num ${cls(n)}">${sgn(n, d)}</td>`;
    return `<div class="scroll" style="max-height:none"><table><thead><tr><th class="l">排名</th><th class="l">股票</th><th class="l">進場位置</th><th>總分</th><th>${Object.values(this.cols).map(c => c[0]).join(' ')}</th><th>收盤</th>${list ? '<th class="l">進榜日</th><th>進榜以來</th>' : ''}<th>近 3 月營收年增</th><th>較前 3 月</th><th>單季營益年增</th><th>毛利率變化</th><th>本益比</th><th>法人 10 日</th><th>離季線</th><th class="l">產業</th><th></th></tr></thead><tbody>
      ${rows.map(r => `<tr class="click" data-code="${esc(r.code)}"><td class="l num">${r.rank ?? DASH}</td><td class="l namecell"><b>${esc(r.name)}</b><span>${esc(r.code)}</span>${r.isNew ? ' <span class="badge err">新進</span>' : ''}</td><td class="l">${this.status(r)}</td><td class="num"><b>${fmt(r.score, 1)}</b></td><td>${this.bars(r.scores)}</td><td class="num">${fmt(r.close, 2)}</td>${list ? `<td class="l num small">${esc(r.since)}</td>${p(r.ret)}` : ''}${p(r.yoy3)}<td class="num ${cls(r.accel)}">${sgn(r.accel, 1, ' 點')}</td><td class="num ${cls(r.opGrowth)}">${Math.abs(r.opGrowth) > 999 ? (r.opGrowth > 0 ? '逾 +999%' : '逾 −999%') : sgn(r.opGrowth, 0)}</td><td class="num ${cls(r.gmChange)}">${sgn(r.gmChange, 1, ' 點')}</td><td class="num">${fmt(r.pe, 1)}${r.pePct != null ? `<span class="tiny muted">（兩年 ${fmt(r.pePct, 0)}%）</span>` : ''}</td>${p(r.instPct)}${p(r.dist)}<td class="l small">${esc(r.sector)}</td><td><button class="small" data-swing="${esc(r.code)}">加入波段評分</button></td></tr>`).join('')}</tbody></table></div>`;
  },
  changes(d) {
    const name = c => { const r = d.members.find(x => x.code === c); return r ? r.name : c; };
    if (d.first) return `<div class="explain">名單在 ${esc(d.date)} 首次建立，進出紀錄從下一個交易日開始。</div>`;
    const link = (c, n) => `<a href="#" data-code="${esc(c)}">${esc(n)}</a>`;
    return `<div class="gchg"><div><h3>今晚新進榜 ${d.added.length} 檔</h3>${d.added.length ? d.added.map(c => link(c, name(c))).join('、') : `<span class="muted small">沒有${d.market.ok ? '' : '（大盤在季線下，暫停新增）'}</span>`}</div>
      <div><h3>今晚剔除 ${d.removed.length} 檔</h3>${d.removed.length ? d.removed.map(x => `<div class="small">${link(x.code, x.name)}：${esc(d.exits[x.why])}，進榜以來 <span class="${cls(x.ret)}">${sgn(x.ret, 1)}</span></div>`).join('') : '<span class="muted small">沒有</span>'}</div></div>`;
  },
  backtest(b) {
    if (!b) return '';
    const h = b.horizons.map(x => `<tr><td class="l">持有 ${esc(x.name)}</td><td class="num"><b>${sgn(x.top, 1)}</b></td><td class="num">${sgn(x.etf, 1)}</td><td class="num">${sgn(x.liquid, 1)}</td><td class="num">${fmt(x.beatEtf, 0)}%</td><td class="num">${fmt(x.win, 0)}%</td><td class="num ${cls(x.worst)}">${sgn(x.worst, 1)}</td></tr>`).join('');
    const s = b.sims.map(x => `<tr><td class="l">${esc(x.name)}</td><td class="num"><b>${sgn(x.cagr, 1)}</b></td><td class="num">${sgn(x.maxDrawdown, 1)}</td><td class="num">${fmt(x.sharpe, 2)}</td>${b.years.map(y => `<td class="num ${cls(x.years[y])}">${sgn(x.years[y], 0)}</td>`).join('')}</tr>`).join('');
    return `<div class="card"><h2>這套規則過去表現如何</h2><div class="small muted">${esc(b.period)}。${esc(b.summary)}</div>
      <div class="scroll" style="max-height:none;margin-top:8px"><table><thead><tr><th class="l">每月選出的名單</th><th>平均報酬</th><th>同期 0050</th><th>同期全體股票</th><th>贏過 0050 的月份</th><th>上漲股票比例</th><th>最差一個月選出的名單</th></tr></thead><tbody>${h}</tbody></table></div>
      <div class="scroll" style="max-height:none;margin-top:12px"><table><thead><tr><th class="l">照規則買賣（已扣成本）</th><th>年化報酬</th><th>最大跌幅</th><th>夏普值</th>${b.years.map(y => `<th>${esc(y)}</th>`).join('')}</tr></thead><tbody>${s}</tbody></table></div>
      <h3 style="margin-top:12px">看這些數字前要知道</h3><ul class="small glim">${b.limits.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
  },
  rules(d) {
    const w = d.weights, tot = Object.values(w).reduce((a, x) => a + x, 0), R = d.rules;
    const why = { growth: '近 3 個月營收年增與加速度、單季營業利益與淨利年增、毛利率變化', momentum: '個股與所屬產業的 20 日、60 日漲幅', inst: `外資加投信近 ${10} 日買賣超占成交量，投信另外計一次`, tech: '站上季線、季線向上、離季線不太遠', value: '本益比與同產業、與自己過去兩年相比' };
    return `<div class="card"><details><summary><b>選股規則與淘汰原因</b></summary>
      <div class="scroll" style="max-height:none;margin-top:8px"><table><thead><tr><th class="l">項目</th><th>權重</th><th class="l">看什麼</th></tr></thead><tbody>${Object.entries(w).map(([k, v]) => `<tr><td class="l">${this.cols[k]}</td><td class="num">${fmt(v / tot * 100, 0)}%</td><td class="l small gwrap">${why[k]}</td></tr>`).join('')}</tbody></table></div>
      <p class="small">每個項目都是跟當晚其他合格股票比，換算成 0 到 100 分。名單最多 ${R.size} 檔，同產業最多 ${R.maxPerSector} 檔。</p>
      <h3>先淘汰（今晚 ${d.total} 檔中剩 ${d.eligible} 檔合格）</h3><ul class="small glim">${Object.entries(d.filters).map(([k, l]) => `<li>${esc(l)}：${d.rejected[k]} 檔</li>`).join('')}</ul>
      <h3>從名單剔除</h3><ul class="small glim">${Object.values(d.exits).map(x => `<li>${esc(x)}</li>`).join('')}</ul>
      <p class="small">加權指數跌破季線時，已在名單的照規則留或剔除，但不加新股票。</p></details></div>`;
  },
  render() {
    const d = this.data, el = $('viewGrowth');
    if (d.error || !d.ready) { el.innerHTML = `<div class="card"><h2>成長股名單</h2><p class="muted">${d.error ? '讀取失敗：' + esc(d.error) : '名單尚未建立，下一次夜間更新後會出現。'}</p></div>`; return; }
    const m = d.market, ready = d.members.filter(r => r.ready).length;
    el.innerHTML = `<div class="card"><h2>成長股名單 <span class="muted small">台股，投資期 3～6 個月，每個交易日晚上更新</span></h2>
      <div class="meta"><span>股價 <b>${esc(d.dates.price)}</b></span><span>法人 <b>${esc(d.dates.inst || DASH)}</b></span><span>本益比 <b>${esc(d.dates.val || DASH)}</b></span><span>融資 <b>${esc(d.dates.margin || DASH)}</b></span><span>計算時間 <b>${tFmt(d.updatedAt, 'Asia/Taipei')}</b></span>${d.restrictedError ? `<span class="badge warn">處置股名單沿用 ${esc(d.dates.restricted || '無資料')}</span>` : ''}</div>
      <div class="stats"><div class="stat"><div class="k">名單檔數</div><div class="v num">${d.members.length}</div><div class="tiny muted">${d.total} 檔中 ${d.eligible} 檔合格</div></div>
        <div class="stat"><div class="k">個股位置符合</div><div class="v num">${ready}</div><div class="tiny muted">站上季線且離季線 ${d.rules.entryDist}% 內</div></div>
        <div class="stat"><div class="k">今晚進出</div><div class="v num">${d.first ? DASH : `+${d.added.length} / −${d.removed.length}`}</div><div class="tiny muted">新進榜／剔除</div></div>
        <div class="stat"><div class="k">大盤開關</div><div class="v ${m.ok ? '' : 'down'}">${m.ok ? '正常' : '偏弱'}</div><div class="tiny muted">加權指數離季線 ${sgn(m.dist, 1)}${m.ok ? '' : '，暫停加新股票'}</div></div></div>
      ${m.ok ? '' : `<div class="gweak"><b>大盤偏弱，先觀察，不急著買。</b>加權指數 ${fmt(m.close, 0)}，低於季線 ${fmt(m.ma60, 0)}。站回季線前，名單只剔除、不加新股票。</div>`}
      ${this.changes(d)}</div>
      <div class="card"><h2>目前名單</h2>${this.table(d.members, true)}<div class="explain">點一列可看月營收、財報、法人與公告。五根長條依序是成長、動能、法人、技術、估值得分。「進榜以來」以收盤價計算並還原除權息，不含交易成本。</div></div>
      ${this.backtest(d.backtest)}
      ${d.bench.length ? `<div class="card"><details><summary><b>候補（前 ${d.rules.enterRank} 名中還沒進名單的 ${d.bench.length} 檔）</b></summary><div style="margin-top:8px">${this.table(d.bench, false)}</div></details></div>` : ''}
      ${this.rules(d)}
      ${d.history.length > 1 ? `<div class="card"><details><summary><b>近期進出紀錄</b></summary>${d.history.map(x => `<div class="small" style="margin-top:6px"><b>${esc(x.date)}</b>（${x.count} 檔）進：${x.added.map(a => esc(a[1])).join('、') || '無'}；出：${x.removed.map(a => `${esc(a.name)} ${sgn(a.ret, 1)}`).join('、') || '無'}</div>`).join('')}</details></div>` : ''}
      <div class="tiny muted">依公開資料與固定規則自動產生，只用來縮小研究範圍，不是投資建議。</div>`;
    el.querySelectorAll('[data-swing]').forEach(x => x.onclick = e => { e.stopPropagation(); Swing.addFrom('TW', x.dataset.swing); });
    el.querySelectorAll('[data-code]').forEach(x => x.onclick = e => { e.preventDefault(); openStock('TW', x.dataset.code); });
  },
};
