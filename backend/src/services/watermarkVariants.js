/**
 * Watermarked display copies of listing photos, generated once and stored in R2.
 *
 * Watermarking on every request meant: fetch the master from R2, decode it at full
 * resolution, re-encode — per photo, per new visitor. A property page with 15
 * photos therefore cost the API hundreds of MB of transient memory. Now the first
 * request renders the copy and stores it under a content-addressed key; every
 * later request is a redirect to the CDN-served file.
 */
import crypto from 'node:crypto';
import { getR2ObjectByUrl, isR2Configured, keyFromPublicUrl, r2ObjectExists, uploadBufferToR2 } from './r2Media.js';
import { WATERMARK_DISPLAY_MAX_DIMENSION, applyTextWatermark } from './watermarkMedia.js';

/** Bump when the watermark look, format, or size changes so old copies are not reused. */
export const VARIANT_VERSION = 'v3';
const VARIANT_FOLDER = `vrgeorgia/wm/${VARIANT_VERSION}`;
const VARIANT_EXT = 'webp';
const VARIANT_CONTENT_TYPE = 'image/webp';
const KNOWN_VARIANTS_MAX = 20_000;
const SOURCE_FETCH_TIMEOUT_MS = 60_000;

/**
 * Promise-based concurrency limiter.
 * @param {number} max
 */
export function createLimiter(max) {
  let active = 0;
  /** @type {Array<() => void>} */
  const queue = [];
  const release = () => {
    active -= 1;
    const nextTask = queue.shift();
    if (nextTask) nextTask();
  };
  /**
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  return function limit(task) {
    return new Promise((resolve, reject) => {
      const run = () => {
        active += 1;
        Promise.resolve()
          .then(task)
          .then(resolve, reject)
          .finally(release);
      };
      if (active < max) run();
      else queue.push(run);
    });
  };
}

/** One full-resolution decode at a time. Two overlapped with photo uploads and restarted the API. */
export const watermarkLimit = createLimiter(1);

/** @type {Map<string, true>} insertion-ordered → cheap LRU */
const knownVariants = new Map();
/** @type {Map<string, Promise<{ publicUrl: string, buffer: Buffer | null }>>} */
const inflight = new Map();

function rememberVariant(key) {
  knownVariants.delete(key);
  knownVariants.set(key, true);
  if (knownVariants.size > KNOWN_VARIANTS_MAX) {
    const oldest = knownVariants.keys().next().value;
    if (oldest !== undefined) knownVariants.delete(oldest);
  }
}

/** @param {string} sourceUrl */
export function variantKeyForSource(sourceUrl) {
  let normalized = String(sourceUrl || '').trim();
  try {
    const u = new URL(normalized);
    normalized = `${u.origin}${u.pathname}`;
  } catch {
    /* keep raw */
  }
  const hash = crypto.createHash('sha1').update(normalized).digest('hex');
  return `${VARIANT_FOLDER}/${hash}.${VARIANT_EXT}`;
}

function publicUrlForKey(key) {
  const base = (process.env.R2_PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');
  return `${base}/${key}`;
}

async function variantExists(publicUrl) {
  const key = keyFromPublicUrl(publicUrl);
  if (!key) return false;
  try {
    return await r2ObjectExists(key);
  } catch (err) {
    console.error('R2 watermark exists check failed:', err?.message || err);
    return false;
  }
}

/**
 * Fetches a source image into memory (bounded by the caller's limiter).
 * @param {string} sourceUrl
 */
export async function fetchSourceImage(sourceUrl) {
  if (keyFromPublicUrl(sourceUrl)) {
    try {
      const stored = await getR2ObjectByUrl(sourceUrl);
      if (stored?.buffer?.length) return stored.buffer;
    } catch (err) {
      const missing = err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404;
      if (!missing) {
        console.error('R2 source read failed:', err?.message || err);
      }
    }
  }
  const upstream = await fetch(sourceUrl, { signal: AbortSignal.timeout(SOURCE_FETCH_TIMEOUT_MS) });
  if (!upstream.ok) {
    const err = new Error(`source ${upstream.status}`);
    err.status = 502;
    throw err;
  }
  return Buffer.from(await upstream.arrayBuffer());
}

/**
 * Renders a display-size watermarked copy (no persistence).
 * @param {string} sourceUrl
 */
export function renderDisplayVariant(sourceUrl) {
  return watermarkLimit(async () => {
    const source = await fetchSourceImage(sourceUrl);
    return applyTextWatermark(source, {
      maxDimension: WATERMARK_DISPLAY_MAX_DIMENSION,
      format: 'webp',
    });
  });
}

/**
 * Returns the CDN URL of the stored watermarked copy, creating it on first use.
 * `buffer` is set only when this call rendered the copy, so the caller can answer
 * the very first request directly instead of redirecting to a just-written object.
 *
 * @param {string} sourceUrl
 * @returns {Promise<{ publicUrl: string, buffer: Buffer | null }>}
 */
export async function getOrCreateDisplayVariant(sourceUrl) {
  if (!isR2Configured()) {
    const err = new Error('R2 is not configured');
    err.code = 'R2_NOT_CONFIGURED';
    throw err;
  }
  const key = variantKeyForSource(sourceUrl);
  const publicUrl = publicUrlForKey(key);
  if (knownVariants.has(key)) {
    rememberVariant(key);
    return { publicUrl, buffer: null };
  }

  const pending = inflight.get(key);
  if (pending) {
    const result = await pending;
    return { publicUrl: result.publicUrl, buffer: null };
  }

  const work = (async () => {
    if (await variantExists(publicUrl)) {
      rememberVariant(key);
      return { publicUrl, buffer: null };
    }
    const buffer = await renderDisplayVariant(sourceUrl);
    await uploadBufferToR2(buffer, {
      key,
      contentType: VARIANT_CONTENT_TYPE,
      cacheControl: 'public, max-age=31536000, immutable',
    });
    rememberVariant(key);
    return { publicUrl, buffer };
  })();

  inflight.set(key, work);
  try {
    return await work;
  } finally {
    inflight.delete(key);
  }
}

/** Test helper. */
export function resetWatermarkVariantState() {
  knownVariants.clear();
  inflight.clear();
}
