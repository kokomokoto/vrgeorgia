/**
 * Retry only missing WebP derived variants (HEAD check per preset).
 * Dry-run by default.
 *
 *   node --import ./src/env-bootstrap.js scripts/backfill-missing-variants.js
 *   MIGRATE_APPLY=1 node --import ./src/env-bootstrap.js scripts/backfill-missing-variants.js
 *   MIGRATE_LIMIT=100 MIGRATE_APPLY=1 ...
 */
import mongoose from 'mongoose';
import {
  DERIVED_PRESETS,
  derivedPublicUrl,
  getOrCreateDerivedVariant,
} from '../src/services/imageVariants.js';
import { isR2Configured } from '../src/services/r2Media.js';

const APPLY = process.env.MIGRATE_APPLY === '1';
const LIMIT = Number(process.env.MIGRATE_LIMIT || 0);
const OFFSET = Number(process.env.MIGRATE_OFFSET || 0);
const HEAD_TIMEOUT_MS = 5_000;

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
  await mongoose.connect(uri);
  const col = mongoose.connection.collection('properties');
  const docs = await col
    .find(
      { photos: { $exists: true, $ne: [] } },
      { projection: { photos: 1, panoramaPhotos: 1 } }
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
  console.log(`total_unique=${urls.length} offset=${OFFSET} batch=${slice.length} apply=${APPLY}`);

  let checked = 0;
  let missingPhotos = 0;
  let missingPresets = 0;
  let fixed = 0;
  let failed = 0;

  for (const url of slice) {
    checked += 1;
    const need = [];
    for (const preset of DERIVED_PRESETS) {
      const pub = derivedPublicUrl(url, preset.id);
      if (!(await objectExists(pub))) need.push(preset);
    }
    if (!need.length) {
      if (checked % 200 === 0) {
        console.log(`progress ${checked}/${slice.length} missing_photos=${missingPhotos} fixed=${fixed}`);
      }
      continue;
    }

    missingPhotos += 1;
    missingPresets += need.length;
    console.log(
      `${APPLY ? 'fix' : 'missing'} ${url} → ${need.map((p) => p.id).join(',')}`
    );

    if (!APPLY) continue;

    for (const preset of need) {
      try {
        await getOrCreateDerivedVariant(url, preset);
        fixed += 1;
      } catch (err) {
        failed += 1;
        console.error(`retry failed: ${preset.id}`, err?.message || err);
      }
    }

    if (checked % 50 === 0) {
      console.log(`progress ${checked}/${slice.length} missing_photos=${missingPhotos} fixed=${fixed}`);
    }
  }

  console.log(
    `checked=${checked} missing_photos=${missingPhotos} missing_presets=${missingPresets} fixed=${fixed} failed=${failed} apply=${APPLY}`
  );
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});