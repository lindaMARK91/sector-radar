'use strict';
// 共用抓取：逾時、重試、尊重 Retry-After，並記錄每個主機的退避時間
const config = require('./config');
const hostBackoff = new Map(); // host -> epoch ms

class HttpError extends Error {
  constructor(message, status, retryAfterMs) { super(message); this.status = status; this.retryAfterMs = retryAfterMs; }
}

function parseRetryAfter(v) {
  if (!v) return 0;
  const n = Number(v);
  if (Number.isFinite(n)) return n * 1000;
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - Date.now()) : 0;
}

function backoffUntil(host) { return hostBackoff.get(host) || 0; }

async function request(url, { timeout = 20000, retries = 2, headers = {}, as = 'json' } = {}) {
  const host = new URL(url).host;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const wait = backoffUntil(host) - Date.now();
    if (wait > 0) throw new HttpError(`${host} 退避中，${Math.ceil(wait / 1000)} 秒後再試`, 429, wait);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, { headers: { 'User-Agent': config.userAgent, ...headers }, signal: ctrl.signal, redirect: 'manual' });
      if (res.status >= 300 && res.status < 400) { // 證交所等來源以轉址表示暫時封鎖：退避 10 分鐘
        const loc = res.headers.get('location');
        if (loc && attempt < retries && !/error|security|block/i.test(loc)) { url = new URL(loc, url).href; continue; }
        hostBackoff.set(host, Date.now() + 10 * 60000);
        throw new HttpError(`來源暫時封鎖（HTTP ${res.status}），退避 10 分鐘`, 429, 10 * 60000);
      }
      if (res.status === 429 || res.status === 503) {
        const ra = parseRetryAfter(res.headers.get('retry-after')) || 60000 * (attempt + 1);
        hostBackoff.set(host, Date.now() + ra);
        throw new HttpError(`來源限流 HTTP ${res.status}`, res.status, ra);
      }
      if (!res.ok) throw new HttpError(`來源 HTTP ${res.status}`, res.status);
      if (as === 'json') return await res.json();
      if (as === 'buffer') return Buffer.from(await res.arrayBuffer());
      return await res.text();
    } catch (e) {
      lastErr = e.name === 'AbortError' ? new HttpError('來源逾時', 0) : e;
      if (lastErr.status === 429 || lastErr.status === 503 || (lastErr.status >= 400 && lastErr.status < 500)) break;
      if (attempt < retries) await new Promise(r => setTimeout(r, 1000 * 2 ** attempt));
    } finally { clearTimeout(timer); }
  }
  throw lastErr;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const idx = i++; try { out[idx] = await fn(items[idx], idx); } catch (e) { out[idx] = { error: e }; } }
  });
  await Promise.all(workers);
  return out;
}

module.exports = { request, mapLimit, HttpError, parseRetryAfter, backoffUntil, _hostBackoff: hostBackoff };
