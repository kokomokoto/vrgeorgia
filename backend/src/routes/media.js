import express from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { applyTextWatermark } from '../services/watermarkMedia.js';
import {
  fetchSourceImage,
  getOrCreateDisplayVariant,
  renderDisplayVariant,
  watermarkLimit,
} from '../services/watermarkVariants.js';
import {
  getOrCreateDerivedVariant,
  presetById,
  presetByWidth,
} from '../services/imageVariants.js';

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

/**
 * GET /api/media/raw?url=<absolute media url>
 * Same-origin / CORS-friendly stream for WebGL 360 viewers (Photo Sphere).
 * R2 public host often has no CORS — browser fetch from the SPA fails without this.
 * Streamed, not buffered: a 10 MB panorama must not sit in API memory per viewer.
 */
router.get('/media/raw', async (req, res) => {
  const url = String(req.query.url || '').trim();
  if (!url || !isAllowedMediaUrl(url)) {
    return res.status(400).json({ message: 'არასწორი ან აკრძალული URL' });
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120_000);
  timeout.unref?.();
  res.on('close', () => controller.abort());
  try {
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
      if (!controller.signal.aborted) console.error('GET /api/media/raw stream:', err?.message || err);
      res.destroy();
      return;
    }
    console.error('GET /api/media/raw:', err);
    res.status(500).json({ message: err?.message || 'მედია ვერ ჩაიტვირთა' });
  } finally {
    clearTimeout(timeout);
  }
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
router.get('/media/watermarked', async (req, res) => {
  const url = String(req.query.url || '').trim();
  if (!url || !isAllowedMediaUrl(url)) {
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
      res.setHeader('Cache-Control', LONG_CACHE);
      return res.redirect(302, variant.publicUrl);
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
