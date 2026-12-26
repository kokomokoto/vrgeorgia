import sharp from 'sharp';
import { uploadImageBuffer } from './mediaStorage.js';
import { ensureDerivedVariantsForUpload } from './imageVariants.js';
import { getOrCreateDisplayVariant } from './watermarkVariants.js';

/** Cloudinary უფასო/საწყისი გეგმის ლიმიტი (~10 MB) — 360° პანორამა */
export const CLOUDINARY_MAX_BYTES = 10 * 1024 * 1024 - 256 * 1024;

/** ჩვეულებრივი ფოტო — ბრაუზერის შეკუმშვის შემდეგ backend safety net */
const REGULAR_MAX_BYTES = 512 * 1024;
const REGULAR_MAX_DIMENSION = 2560;

function formatUploadError(err) {
  const msg = String(err?.message || err || '');
  if (msg.includes('File size too large') || msg.includes('Maximum is')) {
    return 'ფოტო ძალიან დიდია (Cloudinary ~10 MB ლიმიტი). სცადეთ უფრო პატარა ფაილი ან გაზარდეთ Cloudinary გეგმა.';
  }
  return msg || 'ფოტოს ატვირთვა ვერ მოხერხდა';
}

function isPanoramaBuffer(meta) {
  const w = meta.width || 0;
  const h = meta.height || 0;
  if (!w || !h) return false;
  const ratio = w / h;
  return ratio >= 1.92 && ratio <= 2.08;
}

/**
 * 360° პანორამის შეკუმშვა Cloudinary-ის ~10 MB ლიმიტამდე (უცვლელი ლოგიკა).
 */
export async function compressPanoramaPhotoForCloudinary(inputBuffer) {
  const meta = await sharp(inputBuffer, { failOn: 'none' }).metadata();
  let pipeline = sharp(inputBuffer, { failOn: 'none' }).rotate();

  const maxDim = Math.max(meta.width || 0, meta.height || 0);
  if (maxDim > 4096) {
    pipeline = pipeline.resize(4096, 4096, {
      fit: 'inside',
      withoutEnlargement: true,
    });
  }

  let quality = 88;
  let output = await pipeline.jpeg({ quality, mozjpeg: true }).toBuffer();

  let attempts = 0;
  while (output.length > CLOUDINARY_MAX_BYTES && attempts < 24) {
    attempts += 1;
    if (quality > 55) {
      quality -= 5;
      output = await sharp(output).jpeg({ quality, mozjpeg: true }).toBuffer();
      continue;
    }
    const m = await sharp(output).metadata();
    const nw = Math.floor((m.width || 1600) * 0.88);
    const nh = Math.floor((m.height || 1200) * 0.88);
    if (nw < 640 || nh < 480) break;
    output = await sharp(output)
      .resize(nw, nh, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 72, mozjpeg: true })
      .toBuffer();
  }

  if (output.length > CLOUDINARY_MAX_BYTES) {
    throw new Error(formatUploadError({ message: 'File size too large' }));
  }

  return output;
}

/** @deprecated — გამოიყენე compressPanoramaPhotoForCloudinary */
export async function compressImageForCloudinary(inputBuffer) {
  const meta = await sharp(inputBuffer, { failOn: 'none' }).metadata();
  if (isPanoramaBuffer(meta)) {
    return compressPanoramaPhotoForCloudinary(inputBuffer);
  }
  return compressRegularPhotoForCloudinary(inputBuffer);
}

/**
 * ჩვეულებრივი ფოტო — ბრაუზერის შეკუმშვის შემდეგ მსუბუქი Sharp pass (~0.5 MB).
 */
export async function compressRegularPhotoForCloudinary(inputBuffer) {
  const meta = await sharp(inputBuffer, { failOn: 'none' }).metadata();
  let pipeline = sharp(inputBuffer, { failOn: 'none' }).rotate();

  const maxDim = Math.max(meta.width || 0, meta.height || 0);
  if (maxDim > REGULAR_MAX_DIMENSION) {
    pipeline = pipeline.resize(REGULAR_MAX_DIMENSION, REGULAR_MAX_DIMENSION, {
      fit: 'inside',
      withoutEnlargement: true,
    });
  }

  let quality = 85;
  let output = await pipeline
    .jpeg({ quality, mozjpeg: true, progressive: true })
    .toBuffer();

  let attempts = 0;
  while (output.length > REGULAR_MAX_BYTES && attempts < 24) {
    attempts += 1;
    if (quality > 60) {
      quality -= 5;
      output = await sharp(output)
        .jpeg({ quality, mozjpeg: true, progressive: true })
        .toBuffer();
      continue;
    }
    const m = await sharp(output).metadata();
    const nw = Math.floor((m.width || 1600) * 0.85);
    const nh = Math.floor((m.height || 1200) * 0.85);
    if (nw < 640 || nh < 480) break;
    output = await sharp(output)
      .resize(nw, nh, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 70, mozjpeg: true, progressive: true })
      .toBuffer();
  }

  // 0.5 MB სასურველი ზომაა და არა უარის თქმის საფუძველი — ფოტოს დაკარგვა
  // აგენტს აიძულებს მთელი ობიექტი ხელახლა ატვირთოს. ვწყვეტთ მხოლოდ მაშინ,
  // როცა Cloudinary-ის რეალურ ლიმიტსაც სცდება.
  if (output.length > CLOUDINARY_MAX_BYTES) {
    throw new Error(formatUploadError({ message: 'File size too large' }));
  }

  return output;
}

const MEDIA_UPLOAD_ATTEMPTS = 3;

/** Pause extra WebP work while the process is already near the instance limit. */
const DERIVED_RSS_PAUSE_BYTES = 1450 * 1024 * 1024;
let derivedChain = Promise.resolve();

/**
 * Create the public gallery copy and card thumbs after the upload response.
 * Watermarking stays off the request path: one full decode at a time.
 * @param {string} sourceUrl
 */
export async function ensureListingDisplayVariants(sourceUrl) {
  if (!sourceUrl) return;
  try {
    await getOrCreateDisplayVariant(sourceUrl);
  } catch (err) {
    if (err?.code !== 'R2_NOT_CONFIGURED') {
      console.error('watermark variant failed:', err?.message || err);
    }
  }
  await ensureDerivedVariantsForUpload(sourceUrl);
}

function scheduleListingDisplayVariants(url) {
  derivedChain = derivedChain
    .then(async () => {
      for (let i = 0; i < 20; i += 1) {
        if (process.memoryUsage().rss < DERIVED_RSS_PAUSE_BYTES) break;
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      await ensureListingDisplayVariants(url);
    })
    .catch((err) => {
      console.error('listing display variant queue:', err?.message || err);
    });
}

async function uploadWithRetry(buffer) {
  let lastErr = null;
  for (let attempt = 1; attempt <= MEDIA_UPLOAD_ATTEMPTS; attempt++) {
    try {
      return await uploadImageBuffer(buffer, {
        folder: 'vrgeorgia/properties',
        contentType: 'image/jpeg',
        ext: 'jpg',
      });
    } catch (err) {
      lastErr = err;
      // ზომის შეცდომა გამეორებით არ გამოსწორდება
      if (String(err?.message || '').includes('File size too large')) break;
      if (attempt < MEDIA_UPLOAD_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }
  }
  throw lastErr;
}

/**
 * Multer memory ფაილებიდან → შეკუმშვა → media URL-ები (Cloudinary ან R2).
 *
 * ერთი გაუმართავი ფოტო მთელ პაკეტს არ აგდებს: წარმატებულები ინახება და
 * ჩავარდნილები `failures`-ში ბრუნდება, რომ აგენტმა მხოლოდ ისინი ჩაანაცვლოს.
 */
export async function uploadPropertyPhotosFromFiles(files, panoramaFlags = []) {
  const list = files || [];
  if (list.length === 0) {
    return { urls: [], warnings: [], failures: [], panoramaUrls: [] };
  }

  const urls = [];
  const panoramaUrls = [];
  const warnings = [];
  const failures = [];
  const displayAfterResponse = [];

  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    const name = file?.originalname || `ფოტო #${i + 1}`;
    if (!file?.buffer?.length) {
      failures.push({ name, message: 'ფაილი ცარიელია ან ვერ წაიკითხა' });
      continue;
    }
    const isPanorama = Boolean(panoramaFlags[i]);
    const input = file.buffer;
    // Drop the multer copy before sharp allocates the decoded bitmap.
    file.buffer = Buffer.alloc(0);
    try {
      const compressed = isPanorama
        ? await compressPanoramaPhotoForCloudinary(input)
        : await compressRegularPhotoForCloudinary(input);
      const url = await uploadWithRetry(compressed);
      urls.push(url);
      if (isPanorama) {
        panoramaUrls.push(url);
      } else {
        // Gallery wm/v3 and card thumbs must not decode while this request is still compressing.
        displayAfterResponse.push(url);
      }
      const limit = isPanorama ? CLOUDINARY_MAX_BYTES : REGULAR_MAX_BYTES;
      if (file.size > limit) {
        const mbBefore = (file.size / (1024 * 1024)).toFixed(1);
        const mbAfter = (compressed.length / (1024 * 1024)).toFixed(2);
        warnings.push(
          `${name}: ${mbBefore} MB → ${mbAfter} MB (${isPanorama ? '360°' : 'ჩვეულებრივი'} შეკუმშვა)`
        );
      }
    } catch (err) {
      console.error('photo upload failed:', name, err?.message || err);
      failures.push({ name, message: formatUploadError(err) });
    }
  }

  for (const url of displayAfterResponse) scheduleListingDisplayVariants(url);

  return { urls, warnings, failures, panoramaUrls };
}
