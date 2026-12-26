import express from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { applyTextWatermark } from '../services/watermarkMedia.js';
import {
  fetchSourceImage,
  getOrCreateDisplayVariant,
  renderDisplayVariant,
  variantKeyForSource,
  watermarkLimit,
} from '../services/watermarkVariants.js';
import {
  getOrCreateDerivedVariant,
  presetById,
  presetByWidth,
} from '../services/imageVariants.js';
import {
  getR2ObjectByUrl,
  getR2ObjectStreamByUrl,
  isPropertyOriginalUrl,
  keyFromPublicUrl,
} from '../services/r2Media.js';
import { Property } from '../models/Property.js';

const router = express.Router();

export function isAllowedMediaUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    const r2Host = process.env.R2_PUBLIC_BASE_URL
      ? new URL(process.env.R2_PUBLIC_BASE_URL).hostname.toLowerCase()
      : '';
    if (r2Host && host === r2Host) return true;
    if (host.endsWith('.r2.dev')) return true;
    return false;
  } catch {
    return false;
  }
}

const LONG_CACHE = 'public, max-age=86400, stale-while-revalidate=604800';

function normalizeMediaUrl(url) {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return String(url || '').trim();
  }
}

async function isStoredPanoramaUrl(url) {
  const normalized = normalizeMediaUrl(url);
  const found = await Property.findOne({
    $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }],
    panoramaPhotos: { $in: [url, normalized] },
  })
    .select('_id')
    .lean();
  return Boolean(found);
}

async function streamMediaUrl(req, res, url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120_000);
  timeout.unref?.();
  res.on('close', () => controller.abort());
  try {
    if (keyFromPublicUrl(url)) {
      const stored = await getR2ObjectStreamByUrl(url);
      if (!stored?.body) {
        return res.status(404).json({ message: 'მედია ვერ მოიძებნა' });
      }
      res.setHeader('Content-Type', stored.contentType || 'image/jpeg');
      if (stored.contentLength) res.setHeader('Content-Length', String(stored.contentLength));
      res.setHeader('Cache-Control', LONG_CACHE);
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      await pipeline(stored.body, res);
      return;
    }
    const upstream = await fetch(url, { signal: controller.signal });
    if (!upstream.ok || !upstream.body) {
      return res.status(502).json({ message: `წყარო ${upstream.status}` });
    }
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
    const len = upstream.headers.get('content-length');
    if (len) res.setHeader('Content-Length', len);
    res.setHeader('Cache-Control', LONG_CACHE);
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (err) {
    if (res.headersSent) {
      if (!controller.signal.aborted) console.error('media stream:', err?.message || err);
      res.destroy();
      return;
    }
    console.error('media stream:', err);
    res.status(500).json({ message: err?.message || 'მედია ვერ ჩაიტვირთა' });
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * GET /api/media/raw?url=<absolute media url>
 * Same-origin / CORS-friendly stream. Listing masters are refused here;
 * panoramas use /api/media/panorama.
 */
router.get('/media/raw', async (req, res) => {
  const url = String(req.query.url || '').trim();
  if (!url || !isAllowedMediaUrl(url)) {
    return res.status(400).json({ message: 'არასწორი ან აკრძალული URL' });
  }
  if (isPropertyOriginalUrl(url)) {
    return res.status(403).json({ message: 'ორიგინალი ფოტო დახურულია' });
  }
  return streamMediaUrl(req, res, url);
});

/**
 * GET /api/media/panorama?url=<absolute media url>
 * Streams a stored 360 master for the viewer. Ordinary listing photos are refused.
 */
router.get('/media/panorama', async (req, res) => {
  const propertyId = String(req.query.propertyId || '').trim();
  const indexRaw = String(req.query.index || '').trim();
  let url = String(req.query.url || '').trim();

  try {
    if (propertyId && indexRaw !== '') {
      const index = Number(indexRaw);
      if (!/^[a-fA-F0-9]{24}$/.test(propertyId) || !Number.isInteger(index) || index < 0) {
        return res.status(400).json({ message: 'არასწორი ან აკრძალული URL' });
      }
      const property = await Property.findById(propertyId)
        .select('photos panoramaPhotos deletedAt listingVisibility shareToken status')
        .lean();
      if (!property || property.deletedAt) {
        return res.status(404).json({ message: 'მედია ვერ მოიძებნა' });
      }
      const visibility = property.listingVisibility || 'public';
      const shareParam = String(req.query.t || '').trim();
      if (visibility === 'private') {
        return res.status(404).json({ message: 'მედია ვერ მოიძებნა' });
      }
      if (visibility === 'unlisted') {
        const tokenOk = property.shareToken && shareParam && shareParam === property.shareToken;
        if (!tokenOk) return res.status(404).json({ message: 'მედია ვერ მოიძებნა' });
      }
      const photo = Array.isArray(property.photos) ? property.photos[index] : '';
      const panoramas = Array.isArray(property.panoramaPhotos) ? property.panoramaPhotos : [];
      const photoKey = normalizeMediaUrl(photo);
      const isPano = panoramas.some((p) => p === photo || normalizeMediaUrl(p) === photoKey);
      if (!photo || !isPano || !isPropertyOriginalUrl(photo)) {
        return res.status(403).json({ message: 'ორიგინალი ფოტო დახურულია' });
      }
      url = photo;
    } else {
      if (!url || !isAllowedMediaUrl(url) || !isPropertyOriginalUrl(url)) {
        return res.status(400).json({ message: 'არასწორი ან აკრძალული URL' });
      }
      if (!(await isStoredPanoramaUrl(url))) {
        return res.status(403).json({ message: 'ორიგინალი ფოტო დახურულია' });
      }
    }
  } catch (err) {
    console.error('GET /api/media/panorama lookup:', err?.message || err);
    return res.status(500).json({ message: 'პანორამა ვერ ჩაიტვირთა' });
  }
  return streamMediaUrl(req, res, url);
});

/**
 * GET /api/media/variant?url=<absolute>&w=400|800|1600
 * WebP display copy on R2 (create once, then 302 to CDN).
 */
router.get('/media/variant', async (req, res) => {
  const url = String(req.query.url || '').trim();
  if (!url || !isAllowedMediaUrl(url)) {
    return res.status(400).json({ message: 'არასწორი ან აკრძალული URL' });
  }
  if (!isPropertyOriginalUrl(url)) {
    return res.status(400).json({ message: 'არასწორი ან აკრძალული URL' });
  }
  const preset =
    presetById(String(req.query.preset || '').trim()) ||
    presetByWidth(req.query.w);
  try {
    let variant = null;
    try {
      variant = await getOrCreateDerivedVariant(url, preset);
    } catch (err) {
      if (err?.code !== 'R2_NOT_CONFIGURED') {
        console.error('derived variant store failed:', err?.message || err);
      }
    }
    if (variant && !variant.buffer) {
      res.setHeader('Cache-Control', LONG_CACHE);
      return res.redirect(302, variant.publicUrl);
    }
    const out = variant?.buffer;
    if (!out) {
      return res.status(502).json({ message: 'ვარიანტი ვერ შეიქმნა' });
    }
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', LONG_CACHE);
    return res.send(out);
  } catch (err) {
    console.error('GET /api/media/variant:', err?.message || err);
    const status = Number(err?.status) === 502 ? 502 : 500;
    return res.status(status).json({ message: err?.message || 'ვარიანტი ვერ შეიქმნა' });
  }
});

/**
 * GET /api/media/watermarked?url=<absolute media url>
 * Default (inline): redirect to a stored, CDN-served watermarked copy; the first
 * request renders it once. Optional: &download=1 → full-size attachment (save-as).
 */
function isWatermarkDisplayUrl(raw) {
  const key = keyFromPublicUrl(raw);
  return Boolean(key && key.startsWith('vrgeorgia/wm/'));
}

/** Public pages only have the wm URL. Resolve it back to the stored master. */
async function sourceUrlForWatermarkDisplay(wmUrl) {
  const wanted = keyFromPublicUrl(wmUrl);
  if (!wanted) return null;
  const docs = await Property.find({ deletedAt: null, photos: { $exists: true, $ne: [] } })
    .select('photos listingVisibility status')
    .lean();
  for (const doc of docs) {
    const visibility = doc.listingVisibility || 'public';
    if (visibility === 'private') continue;
    for (const photo of doc.photos || []) {
      if (!isPropertyOriginalUrl(photo)) continue;
      if (variantKeyForSource(photo) === wanted) return photo;
    }
  }
  return null;
}

router.get('/media/watermarked', async (req, res) => {
  let url = String(req.query.url || '').trim();
  if (!url || !isAllowedMediaUrl(url)) {
    return res.status(400).json({ message: 'არასწორი ან აკრძალული URL' });
  }
  if (isWatermarkDisplayUrl(url)) {
    const source = await sourceUrlForWatermarkDisplay(url);
    if (!source) return res.status(404).json({ message: 'მედია ვერ მოიძებნა' });
    url = source;
  }
  if (!isPropertyOriginalUrl(url)) {
    return res.status(400).json({ message: 'არასწორი ან აკრძალული URL' });
  }
  const asDownload = ['1', 'true', 'yes'].includes(
    String(req.query.download || '').trim().toLowerCase()
  );

  try {
    if (asDownload) {
      const out = await watermarkLimit(async () =>
        applyTextWatermark(await fetchSourceImage(url), { format: 'jpeg' })
      );
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', LONG_CACHE);
      res.setHeader('Content-Disposition', 'attachment; filename="vhome-photo.jpg"');
      return res.send(out);
    }

    let variant = null;
    try {
      variant = await getOrCreateDisplayVariant(url);
    } catch (err) {
      if (err?.code !== 'R2_NOT_CONFIGURED') {
        console.error('watermark variant store failed:', err?.message || err);
      }
    }

    if (variant && !variant.buffer) {
      // Stream the stored copy. A 302 to the CDN can land on a cached 404
      // even after the object has been written.
      const stored = await getR2ObjectByUrl(variant.publicUrl);
      if (stored?.buffer?.length) {
        res.setHeader('Content-Type', 'image/webp');
        res.setHeader('Cache-Control', LONG_CACHE);
        res.setHeader('Content-Disposition', 'inline');
        return res.send(stored.buffer);
      }
    }

    const out = variant?.buffer || (await renderDisplayVariant(url));
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', LONG_CACHE);
    res.setHeader('Content-Disposition', 'inline');
    return res.send(out);
  } catch (err) {
    console.error('GET /api/media/watermarked:', err?.message || err);
    const status = Number(err?.status) === 502 ? 502 : 500;
    return res.status(status).json({ message: err?.message || 'ვოთერმარკი ვერ შეიქმნა' });
  }
});

export default router;
