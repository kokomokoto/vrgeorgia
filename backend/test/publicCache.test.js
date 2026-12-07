import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  buildPublicCacheKey,
  bumpPublicCacheGeneration,
  getPublicCacheStats,
  invalidatePublicCacheOnWrite,
  isContentWrite,
  publicMicroCache,
  resetPublicCache,
} from '../src/middleware/publicCache.js';

let server;
let base;
let handlerCalls = 0;
let releaseSlow = null;

before(async () => {
  const app = express();
  app.use(invalidatePublicCacheOnWrite);
  app.get('/api/properties', publicMicroCache(), (req, res) => {
    handlerCalls += 1;
    res.json({ n: handlerCalls, q: req.query, auth: Boolean(req.headers.authorization) });
  });
  app.get('/api/agents', publicMicroCache(), async (_req, res) => {
    handlerCalls += 1;
    await new Promise((resolve) => {
      releaseSlow = resolve;
    });
    res.json({ slow: true });
  });
  app.get('/api/content/faq', publicMicroCache(), (_req, res) => {
    handlerCalls += 1;
    res.status(500).json({ message: 'boom' });
  });
  app.post('/api/properties', (_req, res) => res.status(201).json({ ok: true }));
  app.post('/api/analytics/visit', (_req, res) => res.json({ ok: true }));
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  resetPublicCache();
  handlerCalls = 0;
});

describe('publicMicroCache', () => {
  test('second anonymous request is a HIT and does not run the handler', async () => {
    const a = await fetch(`${base}/api/properties?limit=10`);
    const b = await fetch(`${base}/api/properties?limit=10`);
    assert.equal(a.headers.get('x-cache'), 'MISS');
    assert.equal(b.headers.get('x-cache'), 'HIT');
    assert.deepEqual(await a.json(), await b.json());
    assert.equal(handlerCalls, 1);
    assert.match(b.headers.get('cache-control'), /public, max-age=30/);
    assert.match(b.headers.get('vary') || '', /Authorization/i);
  });

  test('query order does not matter, different values do', async () => {
    await fetch(`${base}/api/properties?a=1&b=2`);
    const same = await fetch(`${base}/api/properties?b=2&a=1`);
    const other = await fetch(`${base}/api/properties?a=1&b=3`);
    assert.equal(same.headers.get('x-cache'), 'HIT');
    assert.equal(other.headers.get('x-cache'), 'MISS');
    assert.equal(handlerCalls, 2);
  });

  test('authorized requests bypass the cache', async () => {
    await fetch(`${base}/api/properties`);
    const r = await fetch(`${base}/api/properties`, { headers: { Authorization: 'Bearer x' } });
    assert.equal(r.headers.get('x-cache'), null);
    assert.equal((await r.json()).auth, true);
    assert.equal(handlerCalls, 2);
  });

  test('ETag revalidation answers 304', async () => {
    const first = await fetch(`${base}/api/properties?e=1`);
    const etag = first.headers.get('etag');
    assert.ok(etag);
    // fetch() adds `Cache-Control: no-cache` to conditional requests, which disables
    // freshness by design — use a plain http request like a browser revalidation.
    const status = await new Promise((resolve, reject) => {
      http
        .get(`${base}/api/properties?e=1`, { headers: { 'If-None-Match': etag } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
        .on('error', reject);
    });
    assert.equal(status, 304);
  });

  test('error responses are not cached', async () => {
    await fetch(`${base}/api/content/faq`);
    const r = await fetch(`${base}/api/content/faq`);
    assert.equal(r.status, 500);
    assert.equal(handlerCalls, 2);
  });

  test('simultaneous identical requests are coalesced into one handler run', async () => {
    const pending = Array.from({ length: 5 }, () => fetch(`${base}/api/agents`));
    while (!releaseSlow) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 30));
    releaseSlow();
    releaseSlow = null;
    const responses = await Promise.all(pending);
    const states = responses.map((r) => r.headers.get('x-cache')).sort();
    assert.equal(handlerCalls, 1);
    assert.deepEqual(states, ['COALESCED', 'COALESCED', 'COALESCED', 'COALESCED', 'MISS']);
  });

  test('successful content write invalidates, analytics does not', async () => {
    await fetch(`${base}/api/properties?w=1`);
    await fetch(`${base}/api/analytics/visit`, { method: 'POST' });
    assert.equal((await fetch(`${base}/api/properties?w=1`)).headers.get('x-cache'), 'HIT');
    await fetch(`${base}/api/properties`, { method: 'POST' });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal((await fetch(`${base}/api/properties?w=1`)).headers.get('x-cache'), 'MISS');
    assert.equal(getPublicCacheStats().invalidations, 1);
  });

  test('manual generation bump empties the cache', async () => {
    await fetch(`${base}/api/properties?g=1`);
    bumpPublicCacheGeneration();
    assert.equal(getPublicCacheStats().entries, 0);
  });
});

describe('buildPublicCacheKey', () => {
  test('includes the primary Accept-Language tag', () => {
    const req = { baseUrl: '/api', path: '/agents', query: {}, headers: { 'accept-language': 'en-US,en;q=0.9' } };
    assert.equal(buildPublicCacheKey(req), '/api/agents?#en');
  });

  test('wildcard or missing Accept-Language share one key', () => {
    const base = { baseUrl: '/api', path: '/agents', query: {} };
    const wildcard = buildPublicCacheKey({ ...base, headers: { 'accept-language': '*' } });
    const missing = buildPublicCacheKey({ ...base, headers: {} });
    assert.equal(wildcard, missing);
  });
});

describe('isContentWrite', () => {
  test('classifies writes', () => {
    assert.equal(isContentWrite('POST', '/api/properties'), true);
    assert.equal(isContentWrite('PATCH', '/api/admin/properties/1'), true);
    assert.equal(isContentWrite('GET', '/api/properties'), false);
    assert.equal(isContentWrite('POST', '/api/content/resolve-media'), false);
    assert.equal(isContentWrite('POST', '/api/analytics/visit'), false);
    assert.equal(isContentWrite('POST', '/api/propertiesx'), false);
  });
});
