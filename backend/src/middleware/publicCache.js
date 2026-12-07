/**
 * Short-lived in-process cache for anonymous public GET endpoints
 * (listing grid, map markers, landing stats, site content).
 *
 * - Anonymous requests only: anything carrying `Authorization` goes straight to
 *   the handler, because admins/owners get extra fields in the same routes.
 * - Single-flight: N simultaneous identical requests run the handler once; the
 *   rest wait for that result instead of hitting MongoDB N times.
 * - Bounded: LRU by entry count and total bytes, so the cache cannot grow into
 *   the instance memory limit.
 * - Invalidated by `bumpPublicCacheGeneration()` after successful content writes,
 *   so edits show up immediately instead of after the TTL.
 */
import crypto from 'node:crypto';

export const PUBLIC_CACHE_TTL_MS = 30_000;
const MAX_ENTRIES = 300;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
/** Followers give up waiting on the leader after this and run the handler themselves. */
const FOLLOWER_WAIT_MS = 20_000;

/** @type {Map<string, { body: string, bytes: number, etag: string, contentType: string, cacheControl: string, expiresAt: number }>} */
const entries = new Map();
/** @type {Map<string, Promise<boolean>>} */
const inflight = new Map();
let totalBytes = 0;
let generation = 0;

const stats = { hits: 0, misses: 0, coalesced: 0, stores: 0, evictions: 0, invalidations: 0 };

function removeEntry(key) {
  const entry = entries.get(key);
  if (!entry) return;
  entries.delete(key);
  totalBytes -= entry.bytes;
}

function storeEntry(key, entry) {
  removeEntry(key);
  entries.set(key, entry);
  totalBytes += entry.bytes;
  stats.stores += 1;
  while (entries.size > MAX_ENTRIES || totalBytes > MAX_TOTAL_BYTES) {
    const oldestKey = entries.keys().next().value;
    if (oldestKey === undefined) break;
    removeEntry(oldestKey);
    stats.evictions += 1;
  }
}

function readEntry(key, now) {
  const entry = entries.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    removeEntry(key);
    return null;
  }
  // refresh LRU position
  entries.delete(key);
  entries.set(key, entry);
  return entry;
}

/** Drops every cached response (call after a successful content write). */
export function bumpPublicCacheGeneration() {
  generation += 1;
  entries.clear();
  totalBytes = 0;
  stats.invalidations += 1;
}

export function getPublicCacheStats() {
  return { ...stats, entries: entries.size, bytes: totalBytes, generation };
}

/** Test helper. */
export function resetPublicCache() {
  entries.clear();
  inflight.clear();
  totalBytes = 0;
  generation = 0;
  for (const k of Object.keys(stats)) stats[k] = 0;
}

/**
 * Cache key: path + sorted query + the language fallback header, because
 * `pickLanguage()` reads Accept-Language when `?lang=` is absent.
 * @param {import('express').Request} req
 */
export function buildPublicCacheKey(req) {
  const pathPart = `${req.baseUrl || ''}${req.path || ''}`;
  const query = req.query && typeof req.query === 'object' ? req.query : {};
  const queryPart = Object.keys(query)
    .sort()
    .map((k) => `${k}=${Array.isArray(query[k]) ? query[k].join(',') : String(query[k])}`)
    .join('&');
  const langToken = String(req.headers?.['accept-language'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase()
    .split(/[-_;]/)[0];
  // `*`, empty or junk all fall back to the default language — one cache slot.
  const langHeader = /^[a-z]{2,3}$/.test(langToken) ? langToken : '';
  return `${pathPart}?${queryPart}#${langHeader}`;
}

function sendEntry(req, res, entry, cacheState) {
  res.set('Content-Type', entry.contentType);
  res.set('Cache-Control', entry.cacheControl);
  res.set('ETag', entry.etag);
  res.set('X-Cache', cacheState);
  res.vary('Authorization');
  if (req.fresh) return res.status(304).end();
  return res.status(200).send(entry.body);
}

/**
 * @param {{ ttlMs?: number, cacheControl?: string }} [opts]
 * @returns {import('express').RequestHandler}
 */
export function publicMicroCache(opts = {}) {
  const ttlMs = opts.ttlMs ?? PUBLIC_CACHE_TTL_MS;
  const ttlSec = Math.max(1, Math.round(ttlMs / 1000));
  const defaultCacheControl =
    opts.cacheControl ||
    `public, max-age=${ttlSec}, s-maxage=${ttlSec}, stale-while-revalidate=${ttlSec * 2}`;

  return async function publicMicroCacheMiddleware(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.headers.authorization) {
      res.vary('Authorization');
      return next();
    }

    const key = buildPublicCacheKey(req);
    const cached = readEntry(key, Date.now());
    if (cached) {
      stats.hits += 1;
      return sendEntry(req, res, cached, 'HIT');
    }

    const pending = inflight.get(key);
    if (pending) {
      stats.coalesced += 1;
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), FOLLOWER_WAIT_MS);
        timer.unref?.();
      });
      const stored = await Promise.race([pending, timeout]);
      clearTimeout(timer);
      const entry = stored ? readEntry(key, Date.now()) : null;
      if (entry) return sendEntry(req, res, entry, 'COALESCED');
      return next();
    }

    stats.misses += 1;
    const startedGeneration = generation;
    let settle;
    const leaderDone = new Promise((resolve) => {
      settle = resolve;
    });
    inflight.set(key, leaderDone);
    let settled = false;
    const finish = (storedOk) => {
      if (settled) return;
      settled = true;
      if (inflight.get(key) === leaderDone) inflight.delete(key);
      settle(storedOk);
    };

    const originalSend = res.send.bind(res);
    res.send = function cachedSend(body) {
      res.send = originalSend;
      let storedOk = false;
      if (res.statusCode === 200 && (typeof body === 'string' || Buffer.isBuffer(body))) {
        const text = typeof body === 'string' ? body : body.toString('utf8');
        const bytes = Buffer.byteLength(text);
        const cacheControl = res.get('Cache-Control') || defaultCacheControl;
        const etag = `W/"${crypto.createHash('sha1').update(text).digest('base64url')}"`;
        res.set('Cache-Control', cacheControl);
        res.set('ETag', etag);
        res.set('X-Cache', 'MISS');
        res.vary('Authorization');
        if (bytes <= MAX_ENTRY_BYTES && generation === startedGeneration) {
          storeEntry(key, {
            body: text,
            bytes,
            etag,
            contentType: res.get('Content-Type') || 'application/json; charset=utf-8',
            cacheControl,
            expiresAt: Date.now() + ttlMs,
          });
          storedOk = true;
        }
      }
      finish(storedOk);
      return originalSend(body);
    };

    res.on('close', () => finish(false));
    return next();
  };
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Prefixes whose successful writes change public listings/content.
 * Analytics, auth, messages and search-request comments are excluded:
 * they fire on ordinary page views and would empty the cache constantly.
 */
const CONTENT_WRITE_PREFIXES = [
  '/api/properties',
  '/api/admin',
  '/api/agents',
  '/api/content',
  '/api/tours',
  '/api/scenes',
  '/api/hotspots',
  '/api/upload',
];

/** Read-only endpoints that happen to use POST. */
const NON_MUTATING_POSTS = new Set(['/api/content/resolve-media']);

/** @param {string} method @param {string} path */
export function isContentWrite(method, path) {
  if (!MUTATING_METHODS.has(method)) return false;
  if (NON_MUTATING_POSTS.has(path)) return false;
  return CONTENT_WRITE_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

/** Clears the public cache after any successful content write. */
export function invalidatePublicCacheOnWrite(req, res, next) {
  const fullPath = `${req.baseUrl || ''}${req.path || ''}`;
  if (isContentWrite(req.method, fullPath)) {
    res.on('finish', () => {
      if (res.statusCode < 400) bumpPublicCacheGeneration();
    });
  }
  next();
}
