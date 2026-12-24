/**
 * Re-render stored watermark copies that were generated without a usable font.
 * Dry-run by default. Uses the current VARIANT_VERSION key.
 *
 *   node --import ./src/env-bootstrap.js scripts/repair-broken-watermarks.js
 *   MIGRATE_APPLY=1 node --import ./src/env-bootstrap.js scripts/repair-broken-watermarks.js
 *   WM_SINCE=2026-12-23T19:00:00Z MIGRATE_APPLY=1 ...
 *   MIGRATE_LIMIT=50 MIGRATE_APPLY=1 ...
 */
import mongoose from 'mongoose';
import { isR2Configured, uploadBufferToR2 } from '../src/services/r2Media.js';
import {
  fetchSourceImage,
  variantKeyForSource,
} from '../src/services/watermarkVariants.js';
import { applyTextWatermark, WATERMARK_DISPLAY_MAX_DIMENSION } from '../src/services/watermarkMedia.js';

const APPLY = process.env.MIGRATE_APPLY === '1';
const LIMIT = Number(process.env.MIGRATE_LIMIT || 0);
const OFFSET = Number(process.env.MIGRATE_OFFSET || 0);
const SINCE = new Date(process.env.WM_SINCE || '2026-12-23T19:00:00Z');
const HEAD_TIMEOUT_MS = 8_000;
const MAX_ATTEMPTS = 4;
const RETRY_BASE_MS = 2_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function publicUrlForKey(key) {
  const base = (process.env.R2_PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');
  return `${base}/${key}`;
}

/**
 * @returns {Promise<{ exists: boolean, lastModified: Date | null } | null>}
 */
async function inspectObject(publicUrl) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const res = await fetch(publicUrl, {
        method: 'HEAD',
        signal: AbortSignal.timeout(HEAD_TIMEOUT_MS),
      });
      if (res.status === 404) return { exists: false, lastModified: null };
      if (res.ok) {
        const raw = res.headers.get('last-modified');
        const lastModified = raw ? new Date(raw) : null;
        return { exists: true, lastModified };
      }
    } catch {
      /* transient */
    }
    await sleep(RETRY_BASE_MS * attempt);
  }
  return null;
}

function needsRepair(info) {
  if (!info) return false;
  if (!info.exists) return false;
  if (!info.lastModified || Number.isNaN(info.lastModified.getTime())) return true;
  return info.lastModified >= SINCE;
}

async function main() {
  if (!isR2Configured()) {
    console.error('R2 is not configured');
    process.exit(1);
  }
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('Missing MONGODB_URI');
    process.exit(1);
  }
  if (Number.isNaN(SINCE.getTime())) {
    console.error('Invalid WM_SINCE');
    process.exit(1);
  }

  await mongoose.connect(uri);
  const col = mongoose.connection.collection('properties');
  const docs = await col
    .find(
      { photos: { $exists: true, $ne: [] } },
      { projection: { photos: 1, panoramaPhotos: 1, numericId: 1 } }
    )
    .toArray();

  const urls = [];
  const seenUrl = new Set();
  for (const doc of docs) {
    const panos = new Set((doc.panoramaPhotos || []).map(String));
    for (const u of doc.photos || []) {
      if (typeof u !== 'string' || !u.includes('media.vhome.ge')) continue;
      if (panos.has(u) || seenUrl.has(u)) continue;
      seenUrl.add(u);
      urls.push(u);
    }
  }

  const slice = urls.slice(OFFSET, LIMIT ? OFFSET + LIMIT : undefined);
  console.log(
    `total_unique=${urls.length} offset=${OFFSET} batch=${slice.length} apply=${APPLY} since=${SINCE.toISOString()}`
  );

  let checked = 0;
  let stale = 0;
  let missing = 0;
  let repaired = 0;
  let failed = 0;
  let unknown = 0;

  for (const url of slice) {
    checked += 1;
    const key = variantKeyForSource(url);
    const publicUrl = publicUrlForKey(key);
    const info = await inspectObject(publicUrl);
    if (!info) {
      unknown += 1;
      console.error(`unknown ${url}`);
      continue;
    }
    if (!info.exists) {
      missing += 1;
      continue;
    }
    if (!needsRepair(info)) {
      if (checked % 200 === 0) {
        console.log(`progress ${checked}/${slice.length} stale=${stale} repaired=${repaired}`);
      }
      continue;
    }

    stale += 1;
    console.log(
      `${APPLY ? 'repair' : 'stale'} ${info.lastModified ? info.lastModified.toISOString() : 'no-date'} ${url}`
    );
    if (!APPLY) continue;

    let lastErr = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        const source = await fetchSourceImage(url);
        const buffer = await applyTextWatermark(source, {
          maxDimension: WATERMARK_DISPLAY_MAX_DIMENSION,
          format: 'webp',
        });
        await uploadBufferToR2(buffer, {
          key,
          contentType: 'image/webp',
          cacheControl: 'public, max-age=31536000, immutable',
        });
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        await sleep(RETRY_BASE_MS * attempt);
      }
    }
    if (lastErr) {
      failed += 1;
      console.error(`repair failed ${url}`, lastErr?.message || lastErr);
    } else {
      repaired += 1;
    }
  }

  console.log(
    `checked=${checked} stale=${stale} missing=${missing} repaired=${repaired} failed=${failed} unknown=${unknown} apply=${APPLY}`
  );
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
