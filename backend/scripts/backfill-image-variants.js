/**
 * Backfill WebP display variants for existing R2 property photos.
 * Dry-run by default.
 *
 *   node --import ./src/env-bootstrap.js scripts/backfill-image-variants.js
 *   MIGRATE_APPLY=1 node --import ./src/env-bootstrap.js scripts/backfill-image-variants.js
 *   MIGRATE_LIMIT=50 MIGRATE_APPLY=1 ...
 */
import mongoose from 'mongoose';
import { ensureDerivedVariantsForUpload } from '../src/services/imageVariants.js';
import { isR2Configured } from '../src/services/r2Media.js';

const APPLY = process.env.MIGRATE_APPLY === '1';
const LIMIT = Number(process.env.MIGRATE_LIMIT || 0);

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
  const cursor = col.find(
    { photos: { $exists: true, $ne: [] } },
    { projection: { photos: 1, panoramaPhotos: 1 } }
  );
  let seen = 0;
  let done = 0;
  for await (const doc of cursor) {
    if (LIMIT && seen >= LIMIT) break;
    const panos = new Set((doc.panoramaPhotos || []).map(String));
    const photos = (doc.photos || []).filter((u) => typeof u === 'string' && u.includes('media.vhome.ge'));
    for (const url of photos) {
      if (panos.has(url)) continue;
      seen += 1;
      if (LIMIT && seen > LIMIT) break;
      console.log(`${APPLY ? 'apply' : 'dry-run'} ${url}`);
      if (APPLY) {
        await ensureDerivedVariantsForUpload(url);
        done += 1;
      }
    }
  }
  console.log(`seen=${seen} applied=${done} apply=${APPLY}`);
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});