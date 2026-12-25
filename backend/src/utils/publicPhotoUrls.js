/**
 * Public listing responses must not expose master photo URLs.
 * Masters stay in Mongo for edit/upload; visitors get watermarked or derived copies.
 */
import crypto from 'node:crypto';
import { VARIANT_VERSION } from '../services/watermarkVariants.js';
import { derivedPublicUrl } from '../services/imageVariants.js';
import { isPropertyOriginalUrl } from '../services/r2Media.js';

function normalizeSourceUrl(sourceUrl) {
  let normalized = String(sourceUrl || '').trim();
  try {
    const u = new URL(normalized);
    normalized = `${u.origin}${u.pathname}`;
  } catch {
    /* keep raw */
  }
  return normalized;
}

function r2PublicBase() {
  return (process.env.R2_PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');
}

function apiPublicBase() {
  const fromEnv = (process.env.API_PUBLIC_URL || process.env.TOUR_BUILDER_PUBLIC_URL || '')
    .trim()
    .replace(/\/$/, '');
  if (fromEnv) return fromEnv;
  if (process.env.NODE_ENV === 'production') return 'https://api.vhome.ge';
  return `http://localhost:${process.env.PORT || 5000}`;
}

export function watermarkPublicUrl(sourceUrl) {
  const base = r2PublicBase();
  const normalized = normalizeSourceUrl(sourceUrl);
  if (!base || !normalized.startsWith('http')) return '';
  const hash = crypto.createHash('sha1').update(normalized).digest('hex');
  return `${base}/vrgeorgia/wm/${VARIANT_VERSION}/${hash}.webp`;
}

export function panoramaProxyUrl(sourceUrl, propertyId, index, shareToken) {
  const q = new URLSearchParams();
  if (propertyId != null && Number.isInteger(index) && index >= 0) {
    q.set('propertyId', String(propertyId));
    q.set('index', String(index));
    if (shareToken) q.set('t', String(shareToken));
  } else {
    q.set('url', sourceUrl);
  }
  return `${apiPublicBase()}/api/media/panorama?${q.toString()}`;
}

function photoKey(url) {
  return normalizeSourceUrl(url).toLowerCase();
}

function panoramaKeySet(panoramaPhotos) {
  const keys = new Set();
  for (const url of panoramaPhotos || []) {
    if (url) keys.add(photoKey(url));
  }
  return keys;
}

/**
 * @param {string} url
 * @param {{ panoramaKeys: Set<string>, view: 'list'|'detail' }} opts
 */
export function toPublicPhotoUrl(url, opts) {
  if (!url || !isPropertyOriginalUrl(url)) return url;
  if (opts.panoramaKeys.has(photoKey(url))) {
    if (opts.isOwner) return panoramaProxyUrl(url);
    return panoramaProxyUrl(url, opts.propertyId, opts.index, opts.shareToken);
  }
  if (opts.view === 'list') {
    return derivedPublicUrl(url, 'w400') || watermarkPublicUrl(url) || url;
  }
  return watermarkPublicUrl(url) || url;
}

/**
 * Rewrites photos / panoramaPhotos on a public property payload.
 * @param {object} property
 * @param {{ view?: 'list'|'detail' }} [opts]
 */
export function rewritePublicPropertyPhotos(property, opts = {}) {
  if (!property || typeof property !== 'object') return property;
  const view = opts.view === 'list' ? 'list' : 'detail';
  const shareToken = opts.shareToken;
  const isOwner = Boolean(opts.isOwner);
  const panoramaKeys = panoramaKeySet(property.panoramaPhotos);
  const propertyId = property._id;
  const photos = Array.isArray(property.photos) ? property.photos : [];
  const indexByKey = new Map();
  photos.forEach((url, index) => {
    if (url) indexByKey.set(photoKey(url), index);
  });
  const mapUrl = (url) =>
    toPublicPhotoUrl(url, {
      panoramaKeys,
      view,
      propertyId,
      index: indexByKey.has(photoKey(url)) ? indexByKey.get(photoKey(url)) : undefined,
      shareToken,
      isOwner,
    });
  if (Array.isArray(property.photos)) {
    property.photos = property.photos.map(mapUrl);
  }
  if (Array.isArray(property.panoramaPhotos)) {
    property.panoramaPhotos = property.panoramaPhotos.map(mapUrl);
  }
  return property;
}
