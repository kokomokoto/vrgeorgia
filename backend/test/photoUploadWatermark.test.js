import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureListingDisplayVariants, uploadPropertyPhotosFromFiles } from '../src/services/photoUpload.js';

const photoUploadSrc = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/services/photoUpload.js'),
  'utf8'
);

describe('listing photo upload display copies', () => {
  test('empty upload returns no urls', async () => {
    const out = await uploadPropertyPhotosFromFiles([]);
    assert.deepEqual(out, { urls: [], warnings: [], failures: [], panoramaUrls: [] });
  });

  test('missing source url is a no-op', async () => {
    await ensureListingDisplayVariants('');
    await ensureListingDisplayVariants(null);
  });

  test('regular uploads queue watermark copies with card thumbs', () => {
    assert.match(photoUploadSrc, /getOrCreateDisplayVariant/);
    assert.match(photoUploadSrc, /ensureListingDisplayVariants/);
    assert.match(photoUploadSrc, /displayAfterResponse\.push\(url\)/);
    assert.match(photoUploadSrc, /scheduleListingDisplayVariants\(url\)/);
    assert.doesNotMatch(photoUploadSrc, /scheduleDerivedVariants/);
  });
});
