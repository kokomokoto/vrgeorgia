import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { MAP_VIEW_MAX_PHOTOS, slimForMapView } from '../src/utils/publicProperty.js';
import {
  WATERMARK_DISPLAY_MAX_DIMENSION,
  applyTextWatermark,
  watermarkOutputSize,
} from '../src/services/watermarkMedia.js';
import { createLimiter, variantKeyForSource } from '../src/services/watermarkVariants.js';

describe('slimForMapView', () => {
  test('strips heavy fields and keeps the rest', () => {
    const out = slimForMapView({ _id: '1', title: 't', desc: 'long', amenities: ['a'], mediaLinks: [], price: 5 });
    assert.deepEqual(out, { _id: '1', title: 't', price: 5 });
  });

  test('caps photos and moves the main photo first', () => {
    const photos = Array.from({ length: 15 }, (_, i) => `p${i}`);
    const out = slimForMapView({ photos, mainPhoto: 11 });
    assert.equal(out.photos.length, MAP_VIEW_MAX_PHOTOS);
    assert.equal(out.photos[0], 'p11');
    assert.equal(out.mainPhoto, 0);
    assert.ok(!out.photos.slice(1).includes('p11'));
  });

  test('leaves short photo lists untouched', () => {
    const out = slimForMapView({ photos: ['a', 'b'], mainPhoto: 1 });
    assert.deepEqual(out.photos, ['a', 'b']);
    assert.equal(out.mainPhoto, 1);
  });

  test('passes through non-objects', () => {
    assert.equal(slimForMapView(null), null);
  });
});

describe('watermarkOutputSize', () => {
  test('scales the long side down', () => {
    assert.deepEqual(watermarkOutputSize({ width: 4000, height: 3000 }, 1920), {
      width: 1920,
      height: 1440,
      resized: true,
    });
  });

  test('swaps axes for rotated EXIF orientation', () => {
    const s = watermarkOutputSize({ width: 4000, height: 3000, orientation: 6 }, 1920);
    assert.equal(s.width, 1440);
    assert.equal(s.height, 1920);
  });

  test('does not upscale', () => {
    const s = watermarkOutputSize({ width: 800, height: 600 }, 1920);
    assert.equal(s.width, 800);
    assert.equal(s.resized, false);
  });
});

describe('applyTextWatermark', () => {
  test('display variant is resized WebP at the max dimension', async () => {
    const input = await sharp({
      create: { width: 3000, height: 2000, channels: 3, background: '#88aacc' },
    })
      .jpeg()
      .toBuffer();
    const out = await applyTextWatermark(input, { maxDimension: WATERMARK_DISPLAY_MAX_DIMENSION });
    const meta = await sharp(out).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.width, 1920);
    assert.equal(meta.height, 1280);
  });

  test('download format stays jpeg when requested', async () => {
    const input = await sharp({
      create: { width: 800, height: 600, channels: 3, background: '#88aacc' },
    })
      .jpeg()
      .toBuffer();
    const out = await applyTextWatermark(input, { format: 'jpeg' });
    const meta = await sharp(out).metadata();
    assert.equal(meta.format, 'jpeg');
  });

  test('bundled font file is present for hosts without system fonts', () => {
    const fontPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../assets/fonts/LiberationSans-Bold.ttf'
    );
    assert.equal(fs.existsSync(fontPath), true);
    assert.ok(fs.statSync(fontPath).size > 10_000);
  });

  test('label is real letters, not missing-glyph boxes', async () => {
    const input = await sharp({
      create: { width: 800, height: 600, channels: 3, background: '#d8cfc4' },
    })
      .jpeg()
      .toBuffer();
    const out = await applyTextWatermark(input, { format: 'jpeg' });
    const { data, info } = await sharp(out)
      .extract({ left: 8, top: 540, width: 220, height: 52 })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    let dark = 0;
    let light = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      const y = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      if (y < 90) dark += 1;
      if (y > 200) light += 1;
    }
    // Boxes are hollow outlines; real letters fill more interior and keep a dark stroke.
    assert.ok(dark > 80, `expected stroke pixels, got ${dark}`);
    assert.ok(light > 80, `expected fill pixels, got ${light}`);
  });
});

describe('createLimiter', () => {
  test('never runs more than max tasks at once and keeps results', async () => {
    const limit = createLimiter(2);
    let active = 0;
    let peak = 0;
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        limit(async () => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 15));
          active -= 1;
          return n * 2;
        })
      )
    );
    assert.equal(peak, 2);
    assert.deepEqual(results, [2, 4, 6, 8, 10]);
  });

  test('a failing task does not block the queue', async () => {
    const limit = createLimiter(1);
    await assert.rejects(limit(async () => { throw new Error('x'); }), /x/);
    assert.equal(await limit(async () => 'ok'), 'ok');
  });
});

describe('variantKeyForSource', () => {
  test('is stable and ignores query strings', () => {
    const a = variantKeyForSource('https://media.vhome.ge/vrgeorgia/properties/a.jpg');
    const b = variantKeyForSource('https://media.vhome.ge/vrgeorgia/properties/a.jpg?w=1');
    assert.equal(a, b);
    assert.match(a, /^vrgeorgia\/wm\/v3\/[0-9a-f]{40}\.webp$/);
    assert.notEqual(a, variantKeyForSource('https://media.vhome.ge/vrgeorgia/properties/b.jpg'));
  });
});
