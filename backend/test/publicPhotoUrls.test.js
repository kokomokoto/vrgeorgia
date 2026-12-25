import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { toPublicProperty } from '../src/utils/publicProperty.js';
import { watermarkPublicUrl, panoramaProxyUrl } from '../src/utils/publicPhotoUrls.js';
import { derivedPublicUrl } from '../src/services/imageVariants.js';

const MASTER = 'https://media.vhome.ge/vrgeorgia/properties/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jpg';
const PANO = 'https://media.vhome.ge/vrgeorgia/properties/ffffffff-1111-2222-3333-444444444444.jpg';

describe('public property photo URLs', () => {
  test('detail responses expose watermarked copies, not masters', () => {
    const previousR2 = process.env.R2_PUBLIC_BASE_URL;
    const previousApi = process.env.API_PUBLIC_URL;
    process.env.R2_PUBLIC_BASE_URL = 'https://media.vhome.ge';
    process.env.API_PUBLIC_URL = 'https://api.vhome.ge';
    try {
      const out = toPublicProperty(
        {
          _id: 'abc',
          photos: [MASTER, PANO],
          panoramaPhotos: [PANO],
        },
        { view: 'detail' }
      );
      assert.equal(out.photos[0], watermarkPublicUrl(MASTER));
      assert.equal(out.photos[1], panoramaProxyUrl(PANO, 'abc', 1));
      assert.equal(out.panoramaPhotos[0], panoramaProxyUrl(PANO, 'abc', 1));
      assert.equal(out.photos.includes(MASTER), false);
      assert.equal(String(out.photos[0]).includes('/vrgeorgia/properties/'), false);
      assert.equal(String(out.photos[1]).includes('/vrgeorgia/properties/'), false);
    } finally {
      if (previousR2 === undefined) delete process.env.R2_PUBLIC_BASE_URL;
      else process.env.R2_PUBLIC_BASE_URL = previousR2;
      if (previousApi === undefined) delete process.env.API_PUBLIC_URL;
      else process.env.API_PUBLIC_URL = previousApi;
    }
  });

  test('list responses expose derived copies, not masters', () => {
    const previousR2 = process.env.R2_PUBLIC_BASE_URL;
    process.env.R2_PUBLIC_BASE_URL = 'https://media.vhome.ge';
    try {
      const out = toPublicProperty({ _id: 'abc', photos: [MASTER] }, { view: 'list' });
      assert.equal(out.photos[0], derivedPublicUrl(MASTER, 'w400'));
      assert.equal(out.photos[0].includes('/vrgeorgia/properties/'), false);
    } finally {
      if (previousR2 === undefined) delete process.env.R2_PUBLIC_BASE_URL;
      else process.env.R2_PUBLIC_BASE_URL = previousR2;
    }
  });
});
