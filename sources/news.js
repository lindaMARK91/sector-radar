'use strict';
// 繁中財經跑馬燈：非凡財經短新聞播放清單優先，另收 CNBC、東京電視台 BIZ、金十（需設定授權發布網址）。
// 英日文標題經 Google Cloud Translation 翻成繁中並快取；未設定金鑰時顯示原文並標示「未翻譯」。
const { request, mapLimit } = require('../lib/http');
const store = require('../lib/store');
const config = require('../lib/config');

const MAX_AGE_MS = 36 * 3600 * 1000;
const MAX_ITEMS = 200;

const SOURCES = [
  { id: 'ustv', name: '非凡財經', lang: 'zh-TW', priority: 1, url: 'https://www.youtube.com/feeds/videos.xml?playlist_id=PLAdExbOo1R3w', type: 'youtube', exclude: /錢線百分百|完整版|完整節目|全集|直播|LIVE|Live|live|【完整】/ },
  { id: 'cnbc', name: 'CNBC', lang: 'en', priority: 2, url: 'https://www.cnbc.com/id/100003114/device/rss/rss.html', type: 'rss', fallback: { url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCrp_UI8XtuYfpiqluWLD7Lw', type: 'youtube', note: 'CNBC Television YouTube' }, exclude: /LIVE|Live Stream|livestream/i },
  { id: 'tereto', name: '東京電視台BIZ', lang: 'ja', priority: 2, url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCkKVQ_GNjd8FbAuT6xDcWgg', type: 'youtube', exclude: /【LIVE】|ライブ|LIVE配信|【カンブリア宮殿】|【ガイアの夜明け】|【WBS】フル/ },
  { id: 'jin10', name: '金十數據', lang: 'zh-CN', priority: 3, url: () => config.jin10FeedUrl, type: 'json', requiresAuth: true },
];

const decode = s => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
const tag = (xml, t) => decode((xml.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1]);

function parseYoutube(xml, src) {
  return (xml.match(/<entry>[\s\S]*?<\/entry>/g) || []).map(e => ({
    id: `${src.id}:${tag(e, 'yt:videoId')}`, title: tag(e, 'title'), url: (e.match(/<link rel="alternate" href="([^"]+)"/) || [])[1], publishedAt: new Date(tag(e, 'published')).toISOString(),
  }));
}
function parseRss(xml, src) {
  return (xml.match(/<item>[\s\S]*?<\/item>/g) || []).map(e => ({ id: `${src.id}:${tag(e, 'guid') || tag(e, 'link')}`, title: tag(e, 'title'), url: tag(e, 'link'), publishedAt: new Date(tag(e, 'pubDate')).toISOString() }));
}
// 金十：預期授權後提供 [{id,title|content,time,url}] 或 {data:[...]}
function parseJin10(json, src) {
  const arr = Array.isArray(json) ? json : json.data || json.items || [];
  return arr.map(x => {
    const title = decode(x.title || x.content || x.data?.content || '').replace(/<[^>]+>/g, '');
    return { id: `${src.id}:${x.id}`, title, url: x.url || `https://flash.jin10.com/detail/${x.id}`, publishedAt: new Date((x.time || x.publishedAt || '').replace(' ', 'T') + (/(Z|[+-]\d\d:?\d\d)$/.test(x.time || '') ? '' : '+08:00')).toISOString() };
  }).filter(x => x.title);
}

// 簡轉繁：常用財經字（金十原文為簡體）
const S2T = { '国': '國', '发': '發', '会': '會', '为': '為', '经': '經', '济': '濟', '银': '銀', '行': '行', '价': '價', '涨': '漲', '跌': '跌', '美': '美', '联': '聯', '储': '儲', '利': '利', '率': '率', '据': '據', '数': '數', '统': '統', '计': '計', '将': '將', '对': '對', '于': '於', '与': '與', '这': '這', '时': '時', '间': '間', '长': '長', '总': '總', '理': '理', '议': '議', '财': '財', '务': '務', '预': '預', '算': '算', '报': '報', '导': '導', '称': '稱', '说': '說', '现': '現', '货': '貨', '黄': '黃', '油': '油', '场': '場', '资': '資', '产': '產', '业': '業', '个': '個', '们': '們', '来': '來', '进': '進', '实': '實', '关': '關', '税': '稅', '贸': '貿', '易': '易', '欧': '歐', '元': '元', '区': '區', '机': '機', '构': '構', '买': '買', '卖': '賣', '亿': '億', '万': '萬', '币': '幣', '强': '強', '推': '推', '动': '動', '过': '過', '社': '社', '保': '保', '障': '障', '法': '法', '案': '案', '二': '二', '部': '部', '分': '分', '在': '在', '通': '通', '日': '日', '电': '電', '讯': '訊', '证': '證', '券': '券', '风': '風', '险': '險', '盘': '盤', '收': '收', '开': '開', '指': '指', '标': '標', '准': '準', '维': '維', '持': '持', '调': '調', '查': '查', '应': '應', '该': '該', '军': '軍', '战': '戰', '协': '協', '谈': '談', '判': '判', '记': '記', '录': '錄', '纪': '紀', '选': '選', '举': '舉', '党': '黨', '传': '傳', '闻': '聞', '头': '頭', '条': '條', '规': '規', '则': '則', '仅': '僅', '变': '變', '化': '化', '减': '減', '增': '增', '加': '加', '续': '續', '项': '項', '目': '目', '显': '顯', '示': '示', '达': '達', '营': '營', '收益': '收益', '页': '頁', '问': '問', '题': '題', '执': '執', '级': '級', '别': '別', '东': '東', '亚': '亞', '洲': '洲', '韩': '韓', '俄': '俄', '罗': '羅', '斯': '斯', '乌': '烏', '克': '克', '兰': '蘭', '伊': '伊', '朗': '朗', '马': '馬', '员': '員', '让': '讓', '无': '無', '从': '從', '后': '後', '只': '只', '当': '當', '还': '還', '没': '沒', '给': '給', '认': '認', '为了': '為了', '尔': '爾', '内': '內', '卫': '衛', '门': '門', '针': '針', '众': '眾', '参': '參', '图': '圖', '处': '處', '于是': '於是', '买入': '買入', '价格': '價格', '期': '期', '权': '權', '债': '債', '库': '庫', '汇': '匯', '额': '額', '综': '綜', '合': '合', '厂': '廠', '车': '車', '链': '鏈', '网': '網', '络': '絡', '软': '軟', '件': '件', '芯': '芯', '导体': '導體', '台积电': '台積電', '苹果': '蘋果', '英伟达': '輝達', '特斯拉': '特斯拉' };
function toTraditional(s) {
  let out = s;
  for (const [k, v] of Object.entries(S2T).filter(([k]) => k.length > 1)) out = out.split(k).join(v);
  return [...out].map(c => S2T[c] || c).join('');
}

async function translateBatch(texts, from) {
  if (!config.googleTranslateKey || !texts.length) return null;
  const res = await fetch(`https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(config.googleTranslateKey)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q: texts, source: from, target: 'zh-TW', format: 'text' }),
  });
  if (!res.ok) throw new Error(`翻譯 HTTP ${res.status}`);
  const j = await res.json();
  return j.data.translations.map(t => t.translatedText);
}

async function translateItems(items) {
  const cache = store.get('news/translations', {});
  let translated = 0, failed = null;
  for (const lang of ['en', 'ja']) {
    const need = items.filter(i => i.lang === lang && !cache[i.originalTitle]);
    for (let k = 0; k < need.length; k += 50) {
      try {
        const r = await translateBatch(need.slice(k, k + 50).map(i => i.originalTitle), lang);
        if (!r) break;
        r.forEach((t, j) => { cache[need[k + j].originalTitle] = t; translated++; });
      } catch (e) { failed = e.message; break; }
    }
  }
  for (const i of items) {
    if (i.lang === 'en' || i.lang === 'ja') { i.title = cache[i.originalTitle] || i.originalTitle; i.translated = !!cache[i.originalTitle]; }
  }
  const keys = Object.keys(cache);
  if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete cache[k];
  store.set('news/translations', cache);
  return { translated, failed, provider: config.googleTranslateKey ? 'google' : null };
}

const norm = t => t.replace(/[\s｜|【】\[\]「」『』（）()!！?？,，.。:：、\-—_]/g, '').toLowerCase();

function merge(existing, incoming, now = Date.now()) {
  const byKey = new Map();
  for (const i of [...incoming, ...existing]) {
    if (!i.title || !i.publishedAt || Number.isNaN(Date.parse(i.publishedAt))) continue;
    if (now - Date.parse(i.publishedAt) > MAX_AGE_MS) continue; // 去除過期
    const k = i.url || norm(i.originalTitle || i.title);
    const k2 = norm(i.originalTitle || i.title).slice(0, 40);
    if (byKey.has(k) || byKey.has('t:' + k2)) continue; // 去除重複
    byKey.set(k, i); byKey.set('t:' + k2, i);
  }
  return [...new Set(byKey.values())].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).slice(0, MAX_ITEMS);
}

async function fetchSource(src) {
  const url = typeof src.url === 'function' ? src.url() : src.url;
  if (!url) return { sourceId: src.id, ok: false, skipped: true, error: src.requiresAuth ? '未設定授權發布網址（JIN10_FEED_URL）' : '未設定' };
  const parse = async (u, type) => {
    const body = await request(u, { as: type === 'json' ? 'json' : 'text', retries: 1 });
    return type === 'youtube' ? parseYoutube(body, src) : type === 'rss' ? parseRss(body, src) : parseJin10(body, src);
  };
  let items, via = null;
  try { items = await parse(url, src.type); }
  catch (e) {
    if (!src.fallback) throw e;
    items = await parse(src.fallback.url, src.fallback.type); via = src.fallback.note;
  }
  items = items.filter(i => !(src.exclude && src.exclude.test(i.title)));
  return { sourceId: src.id, ok: true, items: items.map(i => ({ ...i, sourceId: src.id, source: src.name, lang: src.lang, originalTitle: i.title, title: src.lang === 'zh-CN' ? toTraditional(i.title) : i.title, converted: src.lang === 'zh-CN' })), via };
}

async function update() {
  const state = store.get('news/state', { items: [], sources: {} });
  const results = await mapLimit(SOURCES, 4, fetchSource);
  const incoming = [];
  const now = new Date().toISOString();
  results.forEach((r, i) => {
    const src = SOURCES[i];
    const prev = state.sources[src.id] || {};
    if (r?.ok) { incoming.push(...r.items); state.sources[src.id] = { ...prev, name: src.name, lastSuccess: now, lastCount: r.items.length, error: null, via: r.via }; }
    else state.sources[src.id] = { ...prev, name: src.name, lastAttempt: now, error: r?.error?.message || r?.error || '失敗', skipped: !!r?.skipped };
  });
  const tr = await translateItems(incoming);
  state.items = merge(state.items, incoming);
  state.fetchedAt = now;
  state.translation = tr;
  store.set('news/state', state);
  const okCount = results.filter(r => r?.ok).length;
  if (!okCount) throw new Error('所有新聞來源皆失敗，保留最後有效資料');
  return { items: state.items.length, ok: okCount, translated: tr.translated };
}

module.exports = { SOURCES, parseYoutube, parseRss, parseJin10, merge, toTraditional, update, fetchSource };
