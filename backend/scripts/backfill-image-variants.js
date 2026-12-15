/**
 * Backfill WebP display variants for existing R2 property photos.
 * Dry-run by default. Loads URL list first (avoids Mongo cursor timeout).
 *
 *   node --import ./src/env-bootstrap.js scripts/backfill-image-variants.js
 *   MIGRATE_APPLY=1 node --import ./src/env-bootstrap.js scripts/backfill-image-variants.js
 *   MIGRATE_LIMIT=50 MIGRATE_APPLY=1 ...
 *   MIGRATE_OFFSET=500 MIGRATE_APPLY=1 ...
 */
import mongoose from 'mongoose';
import { ensureDerivedVariantsForUpload } from '../src/services/imageVariants.js';
import { isR2Configured } from '../src/services/r2Media.js';

const APPLY = process.env.MIGRATE_APPLY === '1';
const LIMIT = Number(process.env.MIGRATE_LIMIT || 0);
const OFFSET = Number(process.env.MIGRATE_OFFSET || 0);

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

  let done = 0;
  for (const url of slice) {
    console.log(`${APPLY ? 'apply' : 'dry-run'} ${url}`);
    if (APPLY) {
      await ensureDerivedVariantsForUpload(url);
      done += 1;
      if (done % 50 === 0) console.log(`progress ${done}/${slice.length}`);
    }
  }
  console.log(`seen=${slice.length} applied=${done} apply=${APPLY}`);
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});