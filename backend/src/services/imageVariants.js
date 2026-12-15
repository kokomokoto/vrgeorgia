/**
 * Listing photo display variants (WebP) stored on R2 once, served directly from CDN.
 *
 * Homepage/cards should not download full master JPEGs. We generate a few fixed
 * widths at upload (and on first miss) — Cloudinary-style delivery without CF
 * Image Transformations quota.
 */
import crypto from 'node:crypto';
import sharp from 'sharp';
import { isR2Configured, uploadBufferToR2 } from './r2Media.js';
import { createLimiter, fetchSourceImage } from './watermarkVariants.js';

/** Bump when encode settings change so old copies are not reused. */
export const DERIVED_VARIANT_VERSION = 'v1';
const DERIVED_FOLDER = `vrgeorgia/derived/${DERIVED_VARIANT_VERSION}`;

/** @type {Array<{ id: string, width: number, height?: number, fit: 'cover' | 'inside' }>} */
export const DERIVED_PRESETS = [
  { id: 'w400', width: 400, height: 300, fit: 'cover' },
  { id: 'w800', width: 800, height: 600, fit: 'cover' },
  { id: 'w1600', width: 1600, fit: 'inside' },
];

const HEAD_TIMEOUT_MS = 5_000;
const known = new Map();
const inflight = new Map();
const deriveLimit = createLimiter(2);

function remember(key) {
  known.delete(key);
  known.set(key, true);
  if (known.size > 20_000) {
    const oldest = known.keys().next().value;
    if (oldest !== undefined) known.delete(oldest);
  }
}

/** @param {string} sourceUrl */
export function normalizeSourceUrl(sourceUrl) {
  let normalized = String(sourceUrl || '').trim();
  try {
    const u = new URL(normalized);
    normalized = `${u.origin}${u.pathname}`;
  } catch {
    /* keep raw */
  }
  return normalized;
}

/** @param {string} sourceUrl @param {string} presetId */
export function derivedKeyForSource(sourceUrl, presetId) {
  const hash = crypto.createHash('sha1').update(normalizeSourceUrl(sourceUrl)).digest('hex');
  return `${DERIVED_FOLDER}/${presetId}/${hash}.webp`;
}

function publicUrlForKey(key) {
  const base = (process.env.R2_PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');
  return `${base}/${key}`;
}

/** @param {string} sourceUrl @param {string} presetId */
export function derivedPublicUrl(sourceUrl, presetId) {
  return publicUrlForKey(derivedKeyForSource(sourceUrl, presetId));
}

export function presetByWidth(width) {
  const w = Number(width) || 0;
  if (w <= 400) return DERIVED_PRESETS[0];
  if (w <= 800) return DERIVED_PRESETS[1];
  return DERIVED_PRESETS[2];
}

export function presetById(id) {
  return DERIVED_PRESETS.find((p) => p.id === id) || null;
}

async function objectExists(publicUrl) {
  try {
    const res = await fetch(publicUrl, {
      method: 'HEAD',
      signal: AbortSignal.timeout(HEAD_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * @param {Buffer} input
 * @param {{ width: number, height?: number, fit: 'cover' | 'inside' }} preset
 */
export async function renderWebpVariant(input, preset) {
  let pipeline = sharp(input, { failOn: 'none' }).rotate();
  if (preset.fit === 'cover' && preset.height) {
    pipeline = pipeline.resize(preset.width, preset.height, {
      fit: 'cover',
      position: 'centre',
      withoutEnlargement: true,
    });
  } else {
    pipeline = pipeline.resize(preset.width, preset.width, {
      fit: 'inside',
      withoutEnlargement: true,
    });
  }
  return pipeline.webp({ quality: 78, effort: 4 }).toBuffer();
}

/**
 * Ensure one WebP variant exists; redirect callers to the CDN URL.
 * @param {string} sourceUrl
 * @param {{ id: string, width: number, height?: number, fit: 'cover' | 'inside' }} preset
 * @returns {Promise<{ publicUrl: string, buffer: Buffer | null }>}
 */
export async function getOrCreateDerivedVariant(sourceUrl, preset) {
  if (!isR2Configured()) {
    const err = new Error('R2 is not configured');
    err.code = 'R2_NOT_CONFIGURED';
    throw err;
  }
  const key = derivedKeyForSource(sourceUrl, preset.id);
  const publicUrl = publicUrlForKey(key);
  if (known.has(key)) {
    remember(key);
    return { publicUrl, buffer: null };
  }

  const pending = inflight.get(key);
  if (pending) {
    const result = await pending;
    return { publicUrl: result.publicUrl, buffer: null };
  }

  const work = (async () => {
    if (await objectExists(publicUrl)) {
      remember(key);
      return { publicUrl, buffer: null };
    }
    const buffer = await deriveLimit(async () => {
      const source = await fetchSourceImage(sourceUrl);
      return renderWebpVariant(source, preset);
    });
    await uploadBufferToR2(buffer, {
      key,
      contentType: 'image/webp',
      cacheControl: 'public, max-age=31536000, immutable',
    });
    remember(key);
    return { publicUrl, buffer };
  })();

  inflight.set(key, work);
  try {
    return await work;
  } finally {
    inflight.delete(key);
  }
}

/**
 * Best-effort: create all presets after a successful master upload.
 * Failures are logged; the master URL remains valid.
 * @param {string} sourceUrl
 */
export async function ensureDerivedVariantsForUpload(sourceUrl) {
  if (!isR2Configured() || !sourceUrl) return;
  for (const preset of DERIVED_PRESETS) {
    try {
      await getOrCreateDerivedVariant(sourceUrl, preset);
    } catch (err) {
      console.error('derived variant failed:', preset.id, err?.message || err);
    }
  }
}

/** Test helper. */
export function resetDerivedVariantState() {
  known.clear();
  inflight.clear();
}