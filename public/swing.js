'use strict';
/* ---------- 波段選股：風向、計時器、評分、倉位、觀察清單（個人資料只存在這台裝置的瀏覽器） ---------- */
const SC = window.SwingCore;
const SwingStore = {
  key: 'radar.swing.v1', fundsKey: 'radar.swing.funds', timerKey: 'radar.swing.timer',
  read(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { Swing.say('瀏覽器不允許儲存，這次的變更沒有存下來。', 'err'); return false; } },
  all() { const d = this.read(this.key) || {}; return { version: 1, items: (Array.isArray(d.items) ? d.items : []).map(SC.cleanItem).filter(Boolean), market: d.market && typeof d.market === 'object' ? d.market : {} }; },
  save(patch) { return this.write(this.key, { ...this.all(), ...patch }); },
  funds() { return SC.cleanFunds(this.read(this.fundsKey)); },
};
const Swing = {
  market: 'TW', data: {}, drafts: {}, filter: { market: 'all', grade: 'all', status: 'open' }, picked: new Set(), manual: false, more: false, pending: null, undo: null, msg: null, ticker: null,
  today: () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' }),
  marketToday: m => new Date().toLocaleDateString('en-CA', { timeZone: MARKETS[m].zone }),
  blank: m => ({ id: null, market: m, code: '', name: '', sector: '', price: null, priceDate: null, note: '', checks: SC.mergeChecks(m), plan: { entry: null, stop: null, target: null, riskPct: SwingStore.funds().riskPct }, extra: { nextEarnings: null, marginRatio: null }, status: 'watching' }),
  draft() { return this.drafts[this.market] ||= this.blank(this.market); },
  say(text, kind = 'ok') { this.msg = { text, kind }; const b = $('swMsg'); if (b) b.innerHTML = this.msgHtml(); },
  msgHtml() { return this.msg ? `<div class="sw-msg ${this.msg.kind}">${esc(this.msg.text)}${this.undo ? ' <button data-act="undo">復原</button>' : ''}</div>` : ''; },

  async load(m) {
    if (!this.data[m] || this.data[m].error) this.data[m] = await api(`/api/swing?m=${m}`).catch(e => ({ error: e.message, index: [], sectors: {}, stocks: {} }));
    return this.data[m];
  },
  async open() {
    if (!$('swRoot')) { this.shell(); this.bind(); }
    this.tick();
    const m = this.market; await this.load(m); if (m === this.market) this.renderAll();
    // 清單裡其他市場的最新收盤也要用到
    await Promise.all([...new Set(SwingStore.all().items.map(i => i.market))].filter(x => x !== m).map(x => this.load(x)));
    this.renderList();
  },
  // 從成長股名單或個股側欄帶入
  async addFrom(market, code) { closeDrawer(); this.market = market; setView('swing'); await this.load(market); this.pick(code); $('swForm').scrollIntoView({ block: 'start' }); },

  shell() {
    $('viewSwing').innerHTML = `<div id="swRoot"><div class="card" id="swTop"></div><div class="card" id="swPicks"></div><div id="swMsg" aria-live="polite"></div>
      <div class="sw-cols hidden" id="swDetail"><div class="card" id="swForm"></div><div class="card" id="swPlan"></div></div>
      <div class="card" id="swList"></div><div class="card hidden" id="swAi"></div>
      <div class="tiny muted">評分、資金與清單只存在這台裝置的瀏覽器，不會上傳。自動檢核依公開的收盤與延遲資料計算，只用來整理想法，不是投資建議。</div></div>`;
  },
  renderAll() { this.renderTop(); this.renderPicks(); this.renderForm(); this.renderPlan(); this.renderList(); },

  /* ----- 1. 大盤風向與計時器 ----- */
  mood() {
    const m = this.market, saved = SwingStore.all().market[m], ix = (this.data[m]?.index || []).find(i => i.id === SC.MARKETS[m].index), auto = SC.trendOf(ix);
    const now = saved?.date === this.today() ? saved : null, ok = t => (Object.hasOwn(SC.TRENDS, t || '') ? t : null);
    return { auto, trend: ok(now?.by === 'user' ? now.trend : auto), by: now?.by === 'user' ? 'user' : 'auto', note: typeof now?.note === 'string' ? now.note : '', last: saved && !now && ok(saved.trend) ? saved : null };
  },
  saveMood(patch) { const a = SwingStore.all(), o = this.mood(); a.market[this.market] = { date: this.today(), trend: o.trend, by: o.by, note: o.note, ...patch }; SwingStore.save({ market: a.market }); },
  renderTop() {
    const m = this.market, d = this.data[m] || { index: [] }, o = this.mood(), t = SC.TRENDS[o.trend];
    const hint = { TW: '今晚觀察，例如加權與櫃買強弱、成交量', JP: '今晚觀察，例如日經與 TOPIX 強弱、日圓', US: '今晚觀察，例如 CPI、FOMC、非農等總經事件' }[m];
    $('swTop').innerHTML = `<div class="row spread"><h2>波段選股 <span class="muted small">3～6 個月中線強勢股，每晚自動篩選</span></h2><div class="sw-timer" id="swTimer"></div></div>
      <div class="row" style="margin-top:8px"><div class="tabs" role="tablist">${Object.entries({ TW: '🇹🇼 台股', JP: '🇯🇵 日股', US: '🇺🇸 美股' }).map(([k, l]) => `<button role="tab" aria-selected="${k === m}" class="${k === m ? 'on' : ''}" data-market="${k}">${l}</button>`).join('')}</div>
        <div class="row" role="group" aria-label="大盤狀態">${Object.entries(SC.TRENDS).map(([k, x]) => `<button data-trend="${k}" aria-pressed="${o.trend === k}">${x.name}</button>`).join('')}${o.by === 'user' ? '<button data-act="moodAuto">改回自動</button>' : ''}</div></div>
      ${d.error ? `<p class="muted small">市場資料讀取失敗：${esc(d.error)}。仍可手動評分。</p>` : ''}
      <div class="sw-idx">${d.index.map(i => { const s = SC.trendOf(i); return `<div class="stat"><div class="k">${esc(i.name)}</div><div class="v num">${fmt(i.p, i.id === 'usdjpy' ? 2 : 0)}</div><div class="tiny muted">20 日 <span class="${cls(i.r20)}">${sgn(i.r20, 1)}</span> · ${i.id === 'usdjpy' ? (i.r20 > 0 ? '日圓貶值' : '日圓升值') : i.m60 ? `離季線 ${sgn((i.p / i.m60 - 1) * 100, 1)}${s ? ` · ${SC.TRENDS[s].name}` : ''}` : '季線資料還不夠'}</div></div>`; }).join('')}
        <div class="sw-advice ${o.trend || ''}"><b>${t ? `今晚：${t.advice}` : '今晚：請先判斷大盤狀態'}</b><div class="small">${t ? t.risk : '指數資料不足，無法自動判斷'}</div><div class="tiny muted">${o.by === 'user' ? `你判斷為${t.name}${o.auto && o.auto !== o.trend ? `，自動判斷為${SC.TRENDS[o.auto].name}` : ''}` : t ? '依收盤價與 20／60 日均線自動判斷，可自行改' : ''}</div></div></div>
      <input type="text" id="swMood" maxlength="300" placeholder="${hint}" aria-label="今晚市場觀察" value="${esc(o.note)}">
      ${o.last ? `<div class="tiny muted" style="margin-top:4px">上次 ${esc(o.last.date)}：${SC.TRENDS[o.last.trend].name}${o.last.note ? `，${esc(o.last.note)}` : ''}</div>` : ''}`;
    this.tick();
  },
  timer() { const t = SwingStore.read(SwingStore.timerKey) || {}; const left = t.endsAt ? t.endsAt - Date.now() : t.leftMs ?? 6e5; return { running: !!t.endsAt && left > 0, left: Math.min(6e5, Math.max(0, Number.isFinite(left) ? left : 6e5)) }; },
  tick() {
    clearTimeout(this.ticker); const el = $('swTimer'); if (!el) return;
    const t = this.timer(), s = Math.ceil(t.left / 1000), label = t.running ? '暫停' : t.left < 6e5 ? '繼續' : '開始', key = `${label}${s === 0}`;
    if (el.dataset.key !== key || !el.firstChild) { el.dataset.key = key; el.innerHTML = `<span aria-hidden="true">⏱</span> <b class="num" id="swClock" role="timer"></b>${s ? `<button data-act="timer">${label}</button>` : '<span class="badge warn">時間到</span>'}<button data-act="timerReset">重設</button>`; }
    $('swClock').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    if (t.running && state.view === 'swing') this.ticker = setTimeout(() => this.tick(), 250);
  },

  /* ----- 今晚候選：系統從全部股票篩出來的名單 ----- */
  picks() { const d = this.data[this.market]; return d?.ready ? (d.screened ||= SC.screen(this.market, d)) : null; },
  renderPicks() {
    const m = this.market, d = this.data[m], q = this.picks(), el = $('swPicks'), names = Object.fromEntries(SC.checksOf(m).map(c => [c.id, c.name]));
    if (!q) { el.innerHTML = `<h2>今晚候選</h2><p class="muted small">${d ? '這個市場的資料還沒準備好，下次更新後會出現。' : '篩選中…'}</p>`; return; }
    const unit = { TW: '3,000 萬元', JP: '3 億日圓', US: '2,000 萬美元' }[m], scope = { TW: '上市櫃股票', JP: '東證股票', US: 'S&P 500 與觀察名單' }[m], weak = this.mood().trend === 'weak';
    const saved = new Set(SwingStore.all().items.filter(i => i.market === m && i.status !== 'closed').map(i => i.code));
    const row = (r, i) => {
      const by = v => Object.entries(r.checks).filter(([, c]) => c.value === v).map(([k]) => k), pass = by(true), fail = by(false), wait = by(null);
      const pos = r.ready ? `<span class="badge ok">${weak ? '位階符合，等大盤' : '位階符合'}</span>` : r.hot ? '<span class="badge warn">漲多，等拉回</span>' : '<span class="badge">等進場訊號</span>';
      return `<li class="sw-pick"><div class="sw-rank num">${i + 1}</div><div class="sw-pickmain"><div class="row"><a href="#swing" data-info="${esc(r.code)}"><b>${esc(r.x.n)}</b></a><span class="small muted">${esc(r.code)} · ${esc(r.x.s)}</span>${pos}${saved.has(r.code) ? '<span class="badge">已在清單</span>' : ''}</div>
        <div class="small sw-nums">收盤 <b class="num">${fmt(r.x.p)}</b> · 20 日 <span class="${cls(r.x.r20)}">${sgn(r.x.r20, 1)}</span> · 60 日 <span class="${cls(r.x.r60)}">${sgn(r.x.r60, 1)}</span> · 月線 ${fmt(r.x.m20)} · 季線 ${fmt(r.x.m60)}</div>
        ${r.checks.earnings.evidence ? `<div class="small">${esc(r.checks.earnings.evidence)}</div>` : ''}
        <div class="sw-chips">${pass.map(k => `<span class="ok" title="${esc(r.checks[k].evidence)}">✓ ${esc(names[k])}</span>`).join('')}${fail.map(k => `<span class="no" title="${esc(r.checks[k].evidence)}">✗ ${esc(names[k])}</span>`).join('')}</div>
        <div class="tiny muted">待確認：${wait.map(k => esc(names[k])).join('、')}</div>${r.checks.catalyst.evidence ? `<div class="tiny sw-weak">${esc(r.checks.catalyst.evidence)}</div>` : ''}</div>
        <div class="sw-pickend"><div><b class="num">${r.score}</b><span class="small muted"> 分</span></div><div class="tiny muted">最高可到 ${r.max}</div><button data-pick="${esc(r.code)}">寫劇本</button></div></li>`;
    };
    el.innerHTML = `<div class="row spread"><h2>今晚候選 <span class="muted small">${esc(d.date || '')} 收盤，從 ${fmt(q.total, 0)} 檔${scope}篩出 ${q.passed} 檔，依符合項數排序</span></h2>${q.rows.length ? `<button data-act="aiTop">🤖 複製前 ${Math.min(5, q.rows.length)} 檔的 AI 健檢 Prompt</button>` : ''}</div>
      ${weak ? '<div class="gweak" style="margin:10px 0 0"><b>大盤轉弱，這份名單先用來觀察。</b>等指數站回季線，再考慮進場。</div>' : ''}
      ${q.rows.length ? `<ol class="sw-picks">${q.rows.slice(0, this.more ? 20 : 10).map(row).join('')}</ol>${!this.more && q.rows.length > 10 ? `<button data-act="more">再看 ${q.rows.length - 10} 檔</button>` : ''}` : '<p class="muted">今晚沒有股票通過門檻，不用勉強找標的。</p>'}
      <details class="small" style="margin-top:10px"><summary>怎麼篩選與排序</summary><ul class="glim"><li>門檻：20 日平均成交金額至少 ${unit}、股價 > 月線 > 季線且季線上揚、20 日與 60 日漲幅都勝過大盤，近 5 日沒有爆量下跌${m === 'TW' ? '，也不是處置或變更交易股' : ''}。</li><li>排序：先看 10 項檢核中已確認符合的項數，再看進場位階，最後看 60 日漲幅。同族群最多 ${SC.SCREEN.maxPerSector} 檔。</li><li>待確認的項目沒有資料可以自動判斷，不計分，也不代表通過。</li></ul></details>`;
  },
  // 側欄只涵蓋看板上的股票；S&P 500 其他成分股直接開檢核明細
  info(code) { if (this.market === 'US' && !this.data.US.board?.includes(code)) { this.pick(code); $('swForm').scrollIntoView({ block: 'start' }); } else openStock(this.market, code); },
  draftFrom(code) { const m = this.market, x = this.data[m]?.stocks?.[code], d = { ...this.blank(m), code, name: x?.n || '', sector: x?.s || '', price: x?.p ?? null, priceDate: x?.d || null }; d.plan.entry = d.price; d.checks = SC.mergeChecks(m, {}, this.auto(d)); return d; },

  /* ----- 2. 評分表 ----- */
  auto(d) { const D = this.data[d.market] || { index: [], stocks: {} }; return SC.evaluate(d.market, D.stocks?.[d.code] || null, D, d.extra, this.marketToday(d.market)); },
  recheck() { const d = this.draft(); d.checks = SC.mergeChecks(d.market, d.checks, this.auto(d)); },
  // 帶入一檔：清單裡有未結案的同一檔就開啟原紀錄
  pick(code) {
    const m = this.market, x = this.data[m]?.stocks?.[code], old = SwingStore.all().items.find(i => i.market === m && i.code === code && i.status !== 'closed');
    if (old) { this.edit(old.id); this.say(`${old.code} ${old.name} 已在清單，開啟原本的紀錄。`); return; }
    this.drafts[m] = this.draftFrom(code); this.undo = null; this.msg = null;
    if (!x) this.say(m === 'US' ? '這檔不在 S&P 500 或觀察名單內，請手動填寫與勾選。' : '網站沒有這檔的資料，請手動填寫與勾選。', 'warn'); else $('swMsg').innerHTML = '';
    this.renderForm(); this.renderPlan();
  },
  edit(id) { const it = SwingStore.all().items.find(i => i.id === id); if (!it) return; const change = this.market !== it.market; this.market = it.market; this.drafts[it.market] = it; if (change) this.load(it.market).then(() => this.renderAll()); this.renderTop(); this.renderForm(); this.renderPlan(); },
  matches(q) {
    q = q.normalize('NFKC').toLowerCase(); if (!q) return [];
    const out = []; for (const [c, x] of Object.entries(this.data[this.market]?.stocks || {})) { const k = c.toLowerCase(), n = x.n.normalize('NFKC').toLowerCase(); const r = k === q ? 0 : n === q ? 1 : k.startsWith(q) ? 2 : n.startsWith(q) ? 3 : n.includes(q) ? 4 : -1; if (r >= 0) out.push([r, c, x]); }
    return out.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])).slice(0, 8);
  },
  renderFind(q) {
    const r = this.matches(q), raw = q.trim().toUpperCase();
    $('swFound').innerHTML = r.map(([, c, x]) => `<button data-pick="${esc(c)}"><b>${esc(c)}</b> ${esc(x.n)}</button>`).join('') + (/^[A-Z0-9.\-]{1,12}$/.test(raw) && !r.some(x => x[1] === raw) ? `<button data-pick="${esc(raw)}">手動新增 ${esc(raw)}</button>` : '') || (q ? '<span class="small muted">找不到，請改用代號</span>' : '');
  },
  byBadge: k => (k.by === 'user' ? '<span class="badge">自己改</span>' : k.value != null ? '<span class="badge ok">自動</span>' : '<span class="badge warn">待確認</span>'),
  checkRow(c) {
    const k = this.draft().checks[c.id] || { value: null }, b = (v, l, t) => `<button data-check="${c.id}" data-v="${v}" aria-pressed="${String(k.value) === v}" title="${t}" aria-label="${esc(c.name)}：${t}">${l}</button>`;
    const extra = c.id === 'usEarningsDate' ? `<label class="small">下次財報日 <input type="date" data-extra="nextEarnings" value="${esc(this.draft().extra.nextEarnings || '')}"></label>` : c.id === 'jpMargin' ? `<label class="small">信用倍率 <input type="number" min="0" step="0.01" inputmode="decimal" data-extra="marginRatio" value="${esc(this.draft().extra.marginRatio ?? '')}"> 倍</label>` : '';
    return `<div class="sw-check" id="swc-${c.id}"><div><b>${esc(c.name)}</b> <span class="sw-by">${this.byBadge(k)}</span><div class="tiny muted">${esc(c.rule)}</div>${extra}<div class="small sw-ev">${k.evidence ? `${esc(k.evidence)}${k.asOf ? ` <span class="tiny muted">${esc(k.asOf)}</span>` : ''}` : ''}</div></div><div class="sw-tri" role="group" aria-label="${esc(c.name)}">${b('true', '✓', '符合')}${b('false', '✗', '不符合')}${b('null', '？', '待確認')}</div></div>`;
  },
  scoreHtml() {
    const d = this.draft(), r = SC.score(d.market, d.checks), weak = this.mood().trend === 'weak';
    return `<div class="sw-grade g${r.grade}"><b class="num">${r.score}</b><span>／10</span><strong>${r.grade} 級</strong><span>${SC.GRADES[r.grade]}</span></div><div class="small muted">${r.pending ? `${r.pending} 項待確認，最高可到 ${r.max} 分` : '10 項都已確認'}${weak ? '<br><span class="sw-weak">大盤轉弱，先觀察，不開新倉</span>' : ''}</div>`;
  },
  renderForm() {
    $('swDetail').classList.toggle('hidden', !this.manual && !this.draft().code);
    const d = this.draft(), m = this.market, all = SC.checksOf(m), field = (k, l, w = '') => `<label class="${w}"><span>${l}</span><input type="text" data-f="${k}" maxlength="${k === 'note' ? 500 : 60}" value="${esc(d[k] || '')}"></label>`;
    $('swForm').innerHTML = `<div class="row spread"><h2>評分表 <span class="muted small">${SC.MARKETS[m].name}${d.id ? '，編輯清單中的紀錄' : ''}</span></h2><div class="row"><button data-act="new">關閉</button>${d.code ? '<button data-act="refresh">重新帶入最新資料</button>' : ''}</div></div>
      <input type="search" id="swFind" placeholder="${this.data[m] ? '輸入代號或名稱，帶入資料' : '股票資料載入中…'}" ${this.data[m] ? '' : 'disabled'} aria-label="搜尋股票" autocomplete="off"><div class="sw-found" id="swFound"></div>
      ${d.code ? `<div class="sw-fields"><label><span>代號</span><b class="num">${esc(d.code)}</b></label>${field('name', '名稱')}${field('sector', '族群')}<label><span>現價（${SC.MARKETS[m].currency}${d.priceDate ? `，${esc(d.priceDate)} 收盤` : ''}）</span><input type="number" min="0" step="any" inputmode="decimal" data-f="price" value="${esc(d.price ?? '')}"></label>${field('note', '簡短備註', 'wide')}</div>
      <div class="sw-score" id="swScore">${this.scoreHtml()}</div>
      <h3>通用檢核（6 分）</h3>${all.slice(0, 6).map(c => this.checkRow(c)).join('')}
      <h3>${SC.MARKETS[m].name}專屬檢核（4 分）</h3>${all.slice(6).map(c => this.checkRow(c)).join('')}` : '<p class="muted small">先搜尋一檔股票。有資料的項目會自動判斷。</p>'}`;
    liveInput($('swFind'), q => this.renderFind(q));
  },
  patchChecks() { for (const c of SC.checksOf(this.market)) { const el = $('swc-' + c.id); if (el && !el.contains(document.activeElement)) el.outerHTML = this.checkRow(c); } if ($('swScore')) $('swScore').innerHTML = this.scoreHtml(); },

  /* ----- 3. 倉位計算 ----- */
  renderPlan() {
    const d = this.draft(), M = SC.MARKETS[this.market], n = (k, l, v, attr = '') => `<label><span>${l}</span><input type="number" min="0" step="any" inputmode="decimal" data-p="${k}" value="${esc(v ?? '')}" ${attr}></label>`;
    $('swPlan').innerHTML = `<h2>風控與倉位 <span class="muted small">${M.currency}，${M.unit}</span></h2>
      <div class="sw-fields">${n('funds', `總資金（${M.currency}）`, SwingStore.funds()[this.market])}${n('riskPct', '單筆最大風險 %', d.plan.riskPct)}${n('entry', '進場價', d.plan.entry)}${n('stop', '停損價', d.plan.stop)}${n('target', '目標價', d.plan.target)}</div>
      <div id="swCalc">${this.calcHtml()}</div>
      <div class="row" style="margin-top:12px"><label class="small">狀態 <select data-f="status">${Object.entries(SC.STATUS).map(([k, l]) => `<option value="${k}" ${d.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label><button class="on" data-act="save">${d.id ? '更新清單' : '存入觀察清單'}</button></div>`;
  },
  calcHtml() {
    const d = this.draft(), m = this.market, M = SC.MARKETS[m], dec = m === 'US' ? 2 : 0, r = SC.position(m, { ...d.plan, funds: SwingStore.funds()[m] });
    const box = (k, v, sub = '', c = '') => `<div class="stat"><div class="k">${k}</div><div class="v num ${c}">${v}</div><div class="tiny muted">${sub}</div></div>`;
    return `<div class="sw-calc">${box('停損幅度', r.stopPct != null ? fmt(r.stopPct, 1) + '%' : DASH, r.stopPct > 10 ? '超過 10%' : '', r.stopPct > 10 ? 'sw-red' : '')}${box('風險報酬比 R:R', r.rr != null ? `${fmt(r.rr, 2)}：1` : DASH, r.lowRr ? '低於 2：1，不划算' : '', r.lowRr ? 'sw-red' : '')}
      ${box('建議股數', r.shares != null ? esc(SC.sharesText(m, r.shares)) : DASH, r.capped ? '受總資金限制' : '')}${box('投入金額', r.amount != null ? fmt(r.amount, dec) : DASH, r.shares ? `${M.currency}，占資金 ${fmt(r.fundsPct, 1)}%，停損約虧 ${fmt(r.loss, dec)}` : '')}</div>
      ${[...r.errors, ...r.warnings].map(x => `<div class="sw-warn">${esc(x)}</div>`).join('')}${r.lowRr ? '<div class="sw-warn">風險報酬比低於 2：1，考慮等更好的進場價。</div>' : ''}<div class="tiny muted">只計算做多，未含手續費、稅與滑價。</div>`;
  },
  save() {
    const d = this.draft(); if (!d.code) return this.say('請先搜尋並帶入一檔股票。', 'warn');
    const a = SwingStore.all(), now = new Date().toISOString();
    const dup = d.status !== 'closed' && a.items.find(i => i.market === d.market && i.code === d.code && i.status !== 'closed' && i.id !== d.id);
    if (dup) return this.say(`${d.code} 已有一筆未結案的紀錄，請先編輯或結案那一筆。`, 'warn');
    const it = SC.cleanItem({ ...d, id: d.id || SC.newId(d.market, d.code), createdAt: d.createdAt || now, updatedAt: now });
    if (!it) return this.say('代號格式不正確。', 'warn');
    const i = a.items.findIndex(x => x.id === it.id); if (i >= 0) a.items[i] = it; else a.items.unshift(it);
    if (!SwingStore.save({ items: a.items })) return;
    this.drafts[d.market] = it; this.undo = null; this.renderPicks(); this.renderForm(); this.renderPlan(); this.renderList(); this.say(`${it.code} ${it.name} 已存入清單：${it.score} 分，${it.grade} 級。`);
  },

  /* ----- 4. 觀察清單 ----- */
  rows() { const f = this.filter; return SwingStore.all().items.filter(i => (f.market === 'all' || i.market === f.market) && (f.grade === 'all' || i.grade === f.grade) && (f.status === 'all' || (f.status === 'open' ? i.status !== 'closed' : i.status === f.status))); },
  renderList() {
    if (!$('swList')) return;
    const all = SwingStore.all().items, rows = this.rows(), f = this.filter; for (const id of this.picked) if (!all.some(i => i.id === id)) this.picked.delete(id);
    const sel = (k, l, o) => `<label class="small">${l} <select data-filter="${k}">${o.map(([v, t]) => `<option value="${v}" ${f[k] === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`;
    $('swList').innerHTML = `<div class="row spread"><h2>觀察清單 <span class="muted small">${rows.length}／${all.length} 檔</span></h2><div class="row"><button data-act="manual">🔍 自己查一檔</button><button data-act="export">匯出 JSON</button><label class="small"><input type="checkbox" id="swWithFunds"> 含資金設定</label><button data-act="import">匯入 JSON</button><input type="file" id="swFile" accept=".json,application/json" class="hidden"></div></div>
      ${this.pending ? `<div class="explain">檔案有 ${this.pending.items.length} 檔${this.pending.skipped ? `，另有 ${this.pending.skipped} 筆格式不符會略過` : ''}${this.pending.funds ? '，含資金設定' : ''}。<div class="row" style="margin-top:6px"><button data-act="merge">合併到目前清單</button><button data-act="replace">取代目前清單</button><button data-act="cancelImport">取消</button></div></div>` : ''}
      <div class="row" style="margin:10px 0">${sel('market', '市場', [['all', '全部'], ['TW', '台股'], ['JP', '日股'], ['US', '美股']])}${sel('grade', '評級', [['all', '全部'], ['A', 'A 級'], ['B', 'B 級'], ['C', 'C 級']])}${sel('status', '狀態', [['open', '未結案'], ['all', '全部'], ...Object.entries(SC.STATUS)])}<button data-act="ai" ${this.picked.size ? '' : 'disabled'}>🤖 AI 健檢（已選 ${this.picked.size}／5）</button></div>
      ${rows.length ? `<div class="scroll"><table><thead><tr><th class="l">選</th><th class="l">股票</th><th class="l">市場</th><th>評分</th><th class="l">狀態</th><th>最新收盤</th><th>進場</th><th>停損</th><th>目標</th><th>R:R</th><th class="l">備註</th><th class="l">更新</th><th></th></tr></thead><tbody>${rows.map(i => this.row(i)).join('')}</tbody></table></div>` : `<p class="muted small">${all.length ? '沒有符合篩選的標的。' : '清單是空的。在今晚候選按「寫劇本」，再存入清單就會出現在這裡。'}</p>`}`;
  },
  row(i) {
    const x = this.data[i.market]?.stocks?.[i.code], r = SC.position(i.market, i.plan), hit = x && i.plan.stop && i.status !== 'closed' && x.p <= i.plan.stop, pend = SC.score(i.market, i.checks).pending;
    return `<tr><td class="l"><input type="checkbox" data-sel="${esc(i.id)}" ${this.picked.has(i.id) ? 'checked' : ''} aria-label="選取 ${esc(i.code)}"></td><td class="l namecell"><a href="#swing" data-edit="${esc(i.id)}"><b>${esc(i.name || i.code)}</b></a><span>${esc(i.code)}</span></td><td class="l">${MARKETS[i.market].name}</td><td class="num"><span class="sw-tag g${i.grade}">${i.grade}</span> ${i.score}${pend ? `<span class="tiny muted">（${pend} 待確認）</span>` : ''}</td>
      <td class="l"><select data-status="${esc(i.id)}" aria-label="${esc(i.code)} 狀態">${Object.entries(SC.STATUS).map(([k, l]) => `<option value="${k}" ${i.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td><td class="num">${fmt(x?.p ?? i.price)}${hit ? ' <span class="badge err">跌破停損</span>' : ''}</td><td class="num">${fmt(i.plan.entry)}</td><td class="num">${fmt(i.plan.stop)}</td><td class="num">${fmt(i.plan.target)}</td><td class="num ${r.lowRr ? 'sw-red' : ''}">${fmt(r.rr, 2)}</td><td class="l sw-note">${esc(i.note)}</td><td class="l num small">${esc(new Date(i.updatedAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' }))}</td><td><button data-edit="${esc(i.id)}">編輯</button> <button data-del="${esc(i.id)}">刪除</button></td></tr>`;
  },
  ai() {
    const by = new Map(SwingStore.all().items.map(i => [i.id, i])), items = [...this.picked].map(id => by.get(id)).filter(Boolean); this.showPrompt(items);
  },
  showPrompt(items) {
    if (!items.length) return;
    const keep = this.market, trends = {}; for (const m of new Set(items.map(i => i.market))) { this.market = m; trends[m] = this.mood().trend; } this.market = keep;
    const text = SC.buildPrompt(items, { date: this.today(), trends }), el = $('swAi');
    el.classList.remove('hidden');
    el.innerHTML = `<div class="row spread"><h2>AI 健檢 Prompt <span class="muted small">${items.length} 檔</span></h2><div class="row"><button class="on" data-act="copy">複製</button><button data-act="aiClose">關閉</button></div></div><p class="small muted">貼到你常用的 AI。內容包含評分、劇本價位和備註，不含總資金、股數與持有狀態。</p><textarea id="swPrompt" readonly rows="14" aria-label="AI 健檢 Prompt"></textarea>`;
    $('swPrompt').value = text; this.copy(); el.scrollIntoView({ block: 'nearest' });
  },
  async copy() {
    const t = $('swPrompt'); this.undo = null;
    try { await navigator.clipboard.writeText(t.value); } catch { t.focus(); t.select(); let ok = false; try { ok = document.execCommand('copy'); } catch { /* 改由使用者手動複製 */ } if (!ok) return this.say('瀏覽器不允許自動複製，文字已選取，請自行複製。', 'warn'); }
    this.say('Prompt 已複製，可以貼給 AI。');
  },
  exportJson() {
    const out = { version: 1, exportedAt: new Date().toISOString(), items: SwingStore.all().items, ...($('swWithFunds').checked ? { funds: SwingStore.funds() } : {}) };
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' })); a.download = `swing-${this.today()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  finishImport(replace) {
    const p = this.pending, before = SwingStore.all().items, items = SC.mergeItems(replace ? [] : before, p.items);
    if (!SwingStore.save({ items })) return;
    if (p.funds) SwingStore.write(SwingStore.fundsKey, p.funds);
    this.pending = null; this.undo = before; this.drafts = {}; this.renderAll(); this.say(`匯入完成，清單現有 ${items.length} 檔。`);
  },

  act(a) {
    const T = SwingStore;
    if (a === 'timer') { const t = this.timer(); T.write(T.timerKey, t.running ? { endsAt: null, leftMs: t.left } : { endsAt: Date.now() + t.left, leftMs: t.left }); this.tick(); }
    else if (a === 'timerReset') { T.write(T.timerKey, { endsAt: null, leftMs: 6e5 }); this.tick(); }
    else if (a === 'moodAuto') { this.saveMood({ by: 'auto', trend: this.mood().auto }); this.renderTop(); this.renderPicks(); this.patchChecks(); }
    else if (a === 'more') { this.more = true; this.renderPicks(); }
    else if (a === 'aiTop') this.showPrompt(this.picks().rows.slice(0, 5).map(r => this.draftFrom(r.code)));
    else if (a === 'manual') { delete this.drafts[this.market]; this.manual = true; this.renderForm(); this.renderPlan(); $('swForm').scrollIntoView({ block: 'start' }); $('swFind').focus({ preventScroll: true }); }
    else if (a === 'new') { this.manual = false; delete this.drafts[this.market]; this.renderForm(); this.renderPlan(); }
    else if (a === 'refresh') { const d = this.draft(), x = this.data[d.market]?.stocks?.[d.code]; if (x) { d.price = x.p; d.priceDate = x.d; } this.recheck(); this.renderForm(); this.undo = null; this.say(x ? '已帶入最新資料，你自己改過的項目不變。' : '網站沒有這檔的資料。', x ? 'ok' : 'warn'); }
    else if (a === 'save') this.save();
    else if (a === 'export') this.exportJson();
    else if (a === 'import') $('swFile').click();
    else if (a === 'merge' || a === 'replace') this.finishImport(a === 'replace');
    else if (a === 'cancelImport') { this.pending = null; this.renderList(); }
    else if (a === 'undo') { const u = this.undo; this.undo = null; if (u && T.save({ items: u })) { this.renderList(); this.say('已復原。'); } }
    else if (a === 'ai') this.ai();
    else if (a === 'copy') this.copy();
    else if (a === 'aiClose') $('swAi').classList.add('hidden');
  },
  bind() {
    const root = $('swRoot'), num = v => (v === '' || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Number(v));
    root.addEventListener('click', e => {
      const b = e.target.closest('button,a[data-edit],a[data-info]'); if (!b) return; const s = b.dataset;
      if (s.act) this.act(s.act);
      else if (s.market) { this.market = s.market; this.undo = null; this.msg = null; $('swMsg').innerHTML = ''; this.renderAll(); this.load(s.market).then(() => { if (this.market === s.market) this.renderAll(); }); }
      else if (s.trend) { this.saveMood({ by: 'user', trend: s.trend }); this.renderTop(); this.renderPicks(); this.patchChecks(); }
      else if (s.info) { e.preventDefault(); this.info(s.info); }
      else if (s.pick) { this.pick(s.pick); $('swForm').scrollIntoView({ block: 'start' }); }
      else if (s.check) { const d = this.draft(); d.checks[s.check] = { ...d.checks[s.check], value: s.v === 'null' ? null : s.v === 'true', by: 'user' }; $('swc-' + s.check).outerHTML = this.checkRow(SC.checksOf(this.market).find(c => c.id === s.check)); $('swScore').innerHTML = this.scoreHtml(); $('swc-' + s.check).querySelector(`[data-v="${s.v}"]`).focus(); }
      else if (s.edit) { e.preventDefault(); this.edit(s.edit); $('swForm').scrollIntoView({ block: 'start' }); }
      else if (s.del) { const items = SwingStore.all().items, it = items.find(i => i.id === s.del); if (!it || !SwingStore.save({ items: items.filter(i => i.id !== s.del) })) return; this.undo = items; for (const m in this.drafts) if (this.drafts[m].id === s.del) delete this.drafts[m]; this.renderForm(); this.renderPlan(); this.renderList(); this.say(`已刪除 ${it.code} ${it.name}。`); $('swMsg').scrollIntoView({ block: 'nearest' }); }
    });
    root.addEventListener('input', e => {
      const t = e.target, s = t.dataset, d = this.draft();
      if (t.id === 'swMood') this.saveMood({ note: t.value });
      else if (s.f && s.f !== 'status') d[s.f] = s.f === 'price' ? num(t.value) : t.value;
      else if (s.extra) { d.extra[s.extra] = s.extra === 'marginRatio' ? num(t.value) : t.value || null; const id = s.extra === 'marginRatio' ? 'jpMargin' : 'usEarningsDate'; delete d.checks[id]; this.recheck(); this.patchChecks(); const el = $('swc-' + id), k = d.checks[id]; el.querySelector('.sw-ev').textContent = k.evidence; el.querySelector('.sw-by').innerHTML = this.byBadge(k); el.querySelectorAll('[data-v]').forEach(b => b.setAttribute('aria-pressed', String(k.value) === b.dataset.v)); }
      else if (s.p) { const v = num(t.value); if (s.p === 'funds') SwingStore.write(SwingStore.fundsKey, { ...SwingStore.funds(), [this.market]: v }); else { d.plan[s.p] = v; if (s.p === 'riskPct' && v) SwingStore.write(SwingStore.fundsKey, { ...SwingStore.funds(), riskPct: v }); } $('swCalc').innerHTML = this.calcHtml(); }
    });
    root.addEventListener('change', e => {
      const t = e.target, s = t.dataset;
      if (s.f === 'status') this.draft().status = t.value;
      else if (s.filter) { this.filter[s.filter] = t.value; this.renderList(); }
      else if (s.sel) { if (t.checked && this.picked.size >= 5) { t.checked = false; this.undo = null; this.say('一次最多選 5 檔。', 'warn'); return; } if (t.checked) this.picked.add(s.sel); else this.picked.delete(s.sel); const b = root.querySelector('[data-act="ai"]'); b.disabled = !this.picked.size; b.textContent = `🤖 AI 健檢（已選 ${this.picked.size}／5）`; }
      else if (s.status) {
        const items = SwingStore.all().items, it = items.find(i => i.id === s.status); if (!it) return;
        if (t.value !== 'closed' && items.some(i => i.id !== it.id && i.market === it.market && i.code === it.code && i.status !== 'closed')) { t.value = it.status; this.undo = null; this.say(`${it.code} 已有另一筆未結案的紀錄。`, 'warn'); return; }
        it.status = t.value; it.updatedAt = new Date().toISOString(); SwingStore.save({ items }); if (this.undo) { this.undo = null; this.msg = null; $('swMsg').innerHTML = ''; } const d = this.drafts[it.market]; if (d?.id === it.id) { d.status = it.status; this.renderPlan(); } this.renderList();
      }
      else if (t.id === 'swFile' && t.files[0]) { const f = t.files[0]; (f.size > 5e6 ? Promise.reject(new Error('檔案超過 5 MB')) : f.text()).then(x => { this.pending = SC.parseImport(x); this.renderList(); }).catch(err => { this.undo = null; this.say(`匯入失敗：${err.message}`, 'err'); }); t.value = ''; }
    });
    root.addEventListener('keydown', e => { if (e.target.id !== 'swFind' || e.key !== 'Enter' || e.isComposing) return; e.preventDefault(); const q = e.target.value.trim(), r = this.matches(q); if (r.length) this.pick(r[0][1]); else if (/^[A-Z0-9.\-]{1,12}$/i.test(q)) this.pick(q.toUpperCase()); });
    window.addEventListener('storage', e => { if (e.key === SwingStore.key) this.renderList(); }); // 另一個分頁改了清單
  },
};
