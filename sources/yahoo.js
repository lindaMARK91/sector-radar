'use strict';
// Yahoo Finance 非官方圖表介面：延遲行情。條款限制個人用途，正式商用需另取授權。
const { request, mapLimit } = require('../lib/http');
const BASE = 'https://query1.finance.yahoo.com';

function parseSpark(json) {
  const out = {};
  for (const r of json?.spark?.result || []) {
    const resp = r.response?.[0];
    const m = resp?.meta;
    if (!m) continue;
    const closes = resp.indicators?.quote?.[0]?.close || [];
    const ts = resp.timestamp || [];
    out[r.symbol] = {
      symbol: r.symbol,
      price: m.regularMarketPrice ?? null,
      previousClose: m.chartPreviousClose ?? m.previousClose ?? null,
      volume: m.regularMarketVolume ?? null,
      high: m.regularMarketDayHigh ?? null,
      low: m.regularMarketDayLow ?? null,
      marketTime: m.regularMarketTime ? new Date(m.regularMarketTime * 1000).toISOString() : null,
      series: ts.map((t, i) => [t, closes[i]]).filter(x => x[1] != null),
    };
  }
  return out;
}

async function spark(symbols, { range = '1d', interval = '5m', concurrency = 3 } = {}) {
  const batches = [];
  for (let i = 0; i < symbols.length; i += 20) batches.push(symbols.slice(i, i + 20));
  const results = await mapLimit(batches, concurrency, b => request(`${BASE}/v7/finance/spark?symbols=${encodeURIComponent(b.join(','))}&range=${range}&interval=${interval}`));
  const quotes = {}; const errors = [];
  results.forEach((r, i) => { if (r?.error) errors.push({ batch: i, error: r.error.message }); else Object.assign(quotes, parseSpark(r)); });
  return { quotes, errors };
}

function parseChart(json) {
  const r = json?.chart?.result?.[0];
  if (!r) return null;
  const q = r.indicators?.quote?.[0] || {};
  const bars = (r.timestamp || []).map((t, i) => ({ t: t * 1000, o: q.open?.[i], h: q.high?.[i], l: q.low?.[i], c: q.close?.[i], v: q.volume?.[i] })).filter(b => b.c != null);
  const m = r.meta || {};
  return { meta: { symbol: m.symbol, price: m.regularMarketPrice, previousClose: m.chartPreviousClose ?? m.previousClose, volume: m.regularMarketVolume, currency: m.currency, marketTime: m.regularMarketTime ? new Date(m.regularMarketTime * 1000).toISOString() : null, granularity: m.dataGranularity }, bars };
}

async function chart(symbol, { range = '1d', interval = '1m' } = {}) {
  return parseChart(await request(`${BASE}/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}&includePrePost=false`));
}

module.exports = { spark, chart, parseSpark, parseChart };
