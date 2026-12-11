'use strict';
// 個股調查資訊：點擊個股才查詢。消息與公告、5／15 分鐘量能、均線與突破、近期漲幅、同族群排名、相對市場、分時與 VWAP。
const { request } = require('../lib/http');
const store = require('../lib/store');
const { pct, avg } = require('../lib/num');
const time = require('../lib/time');
const yahoo = require('./yahoo');

const cache = new Map();

function volumeWindows(allBars, minutes, barMinutes = 1) {
  let end = allBars.length; // 去掉收盤後成交量為 0 的尾端佔位 K 棒
  while (end > 0 && !allBars[end - 1].v) end--;
  const bars = allBars.slice(0, end);
  const n = Math.max(1, Math.round(minutes / barMinutes));
  if (bars.length < n) return null;
  const sum = arr => arr.reduce((a, b) => a + (b.v || 0), 0);
  const cur = sum(bars.slice(-n));
  const prevs = [];
  for (let k = 1; k <= 10 && bars.length >= n * (k + 1); k++) prevs.push(sum(bars.slice(-n * (k + 1), -n * k)));
  return { minutes, shares: cur, ratio: prevs.length && avg(prevs) ? cur / avg(prevs) : null, basis: `前 ${prevs.length} 個同長度區間平均`, samples: prevs.length, start: new Date(bars.at(-n).t).toISOString(), end: new Date(bars.at(-1).t).toISOString() };
}

function vwap(bars) {
  let pv = 0, v = 0;
  for (const b of bars) { if (!b.v) continue; pv += ((b.h + b.l + b.c) / 3) * b.v; v += b.v; }
  return v ? pv / v : null;
}

function technical(closes, highs, price) {
  const sma = n => (closes.length >= n ? avg(closes.slice(-n)) : null);
  const hi = n => (highs.length >= n ? Math.max(...highs.slice(-n)) : null);
  const h20 = hi(20), h60 = hi(60);
  const ret = n => (closes.length > n ? pct(price, closes.at(-1 - n)) : null);
  return { sma5: sma(5), sma20: sma(20), sma60: sma(60), high20: h20, high60: h60, breakout20: h20 != null && price != null ? price > h20 : null, breakout60: h60 != null && price != null ? price > h60 : null, distance20: pct(price, h20), distance60: pct(price, h60), return5: ret(5), return20: ret(20), return60: ret(60) };
}

async function announcementsTW(code, market) {
  const key = `tw/announcements-${market}`;
  let c = store.get(key);
  if (!c || Date.now() - Date.parse(c.fetchedAt) > 15 * 60000) {
    try {
      const rows = await request(market === 'tse' ? 'https://openapi.twse.com.tw/v1/opendata/t187ap04_L' : 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap04_O');
      c = { fetchedAt: new Date().toISOString(), rows: rows.map(r => ({ code: r['公司代號'] || r.SecuritiesCompanyCode, date: time.rocToIso(r['發言日期']), title: String(r['主旨 '] || r['主旨'] || '').replace(/\s+/g, ' ').trim() })) };
      store.set(key, c);
    } catch (e) { return { items: [], error: e.message }; }
  }
  return { items: c.rows.filter(r => r.code === code).slice(0, 10), source: market === 'tse' ? '證交所重大訊息' : '櫃買中心重大訊息', fetchedAt: c.fetchedAt };
}

function relatedNews(name, code) {
  const items = store.get('news/state', { items: [] }).items;
  const keys = [name, code].filter(k => k && String(k).length >= 2);
  return items.filter(i => keys.some(k => (i.title + (i.originalTitle || '')).includes(k))).slice(0, 8);
}

async function insight({ market, code, row, sectorRows, marketAverage }) {
  const ck = `${market}:${code}`;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < 60000) return hit.data;
  const symbol = market === 'TW' ? `${code}.${row?.market === 'otc' ? 'TWO' : 'TW'}` : market === 'JP' ? `${code}.T` : code;
  const out = { market, code, name: row?.name || code, symbol, sources: {} };
  try {
    const c = await yahoo.chart(symbol, { range: '1d', interval: market === 'US' ? '1m' : '5m' });
    const barMin = market === 'US' ? 1 : 5;
    out.quote = { price: c.meta.price, previousClose: c.meta.previousClose, dayChange: pct(c.meta.price, c.meta.previousClose), marketTime: c.meta.marketTime, currency: c.meta.currency };
    out.chart = c.bars.map(b => [b.t, b.c]);
    out.vwap = vwap(c.bars);
    out.vwapBasis = '以分 K（最高＋最低＋收盤）／3 × 成交量加權估算';
    out.volume = { five: volumeWindows(c.bars, 5, barMin), fifteen: volumeWindows(c.bars, 15, barMin), barMinutes: barMin };
    out.sources.intraday = { ok: true, source: 'Yahoo', granularity: `${barMin}m` };
  } catch (e) { out.sources.intraday = { ok: false, error: e.message }; }
  try {
    const d = await yahoo.chart(symbol, { range: '6mo', interval: '1d' });
    const bars = d.bars.filter(b => new Date(b.t).toISOString().slice(0, 10) < (out.quote?.marketTime || '9999').slice(0, 10));
    out.technical = technical(bars.map(b => b.c), bars.map(b => b.h), out.quote?.price ?? d.meta.price);
    out.sources.daily = { ok: true, source: 'Yahoo 日線' };
  } catch (e) { out.sources.daily = { ok: false, error: e.message }; }
  if (sectorRows?.length) {
    const sorted = sectorRows.filter(r => r.change != null).sort((a, b) => b.change - a.change);
    out.sectorRank = { rank: sorted.findIndex(r => r.code === code) + 1 || null, of: sorted.length, sector: row?.sector };
  }
  out.relative = { dayChange: row?.dayChange ?? out.quote?.dayChange ?? null, marketAverage: marketAverage ?? null, vsMarket: row?.dayChange != null && marketAverage != null ? row.dayChange - marketAverage : null };
  out.news = relatedNews(out.name, code);
  out.newsMatch = '公司名稱／代號比對跑馬燈新聞；相關消息不代表漲跌原因';
  if (market === 'TW') out.announcements = await announcementsTW(code, row?.market || 'tse');
  else out.announcements = { items: [], note: '此市場未接公告來源' };
  out.fetchedAt = new Date().toISOString();
  cache.set(ck, { at: Date.now(), data: out });
  return out;
}

module.exports = { insight, volumeWindows, vwap, technical };
