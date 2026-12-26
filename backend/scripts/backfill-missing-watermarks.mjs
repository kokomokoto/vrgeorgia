/**
 * Create missing wm/v3 display copies. Checks R2 directly because public HEAD
 * on media.vhome.ge returns 403.
 *
 *   node --import ./src/env-bootstrap.js scripts/backfill-missing-watermarks.mjs
 *   MIGRATE_APPLY=1 node --import ./src/env-bootstrap.js scripts/backfill-missing-watermarks.mjs
 */
import mongoose from 'mongoose';
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getOrCreateDisplayVariant, variantKeyForSource } from '../src/services/watermarkVariants.js';

const APPLY = process.env.MIGRATE_APPLY === '1';

const s3 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.CF_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

async function exists(key) {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: process.env.R2_BUCKET, Key: key }));
    return true;
  } catch (err) {
    const status = err?.$metadata?.httpStatusCode;
    if (status === 404 || err?.name === 'NotFound' || err?.name === 'NoSuchKey') return false;
    throw err;
  }
}

await mongoose.connect(process.env.MONGODB_URI);
const docs = await mongoose.connection
  .collection('properties')
  .find({ photos: { $exists: true, $ne: [] } }, { projection: { photos: 1, panoramaPhotos: 1 } })
  .toArray();

const urls = [];
const seen = new Set();
for (const doc of docs) {
  const panos = new Set((doc.panoramaPhotos || []).map(String));
  for (const url of doc.photos || []) {
    if (typeof url !== 'string' || !url.includes('/vrgeorgia/properties/')) continue;
    if (panos.has(url) || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
  }
}

let missing = 0;
let fixed = 0;
let failed = 0;
let checked = 0;
for (const url of urls) {
  checked += 1;
  const key = variantKeyForSource(url);
  if (await exists(key)) {
    if (checked % 500 === 0) {
      console.log(`checked=${checked}/${urls.length} missing=${missing} fixed=${fixed}`);
    }
    continue;
  }
  missing += 1;
  if (!APPLY) continue;
  try {
    await getOrCreateDisplayVariant(url);
    fixed += 1;
  } catch (err) {
    failed += 1;
    console.error('fail', key, err?.message || err);
  }
  if (missing % 20 === 0) {
    console.log(
      `progress checked=${checked}/${urls.length} missing=${missing} fixed=${fixed} failed=${failed}`
    );
  }
}

console.log(
  `unique=${urls.length} checked=${checked} missing=${missing} fixed=${fixed} failed=${failed} apply=${APPLY}`
);
await mongoose.disconnect();
