import { getApiBase } from './config';
import { sha1Hex } from './sha1';

export type PropertyImageVariant = 'thumb' | 'large' | 'original';

export type ResolvePropertyImageOptions = {
  isPanorama?: boolean;
  /**
   * ნაგულისხმევად false (მთავარი/სია სუფთა).
   * განცხადების გვერდზე გადაეცით true — მარჯვენა კლიკითაც ვოთერმარკიანი ფაილი ჩამოდის.
   */
  watermark?: boolean;
};

/** Must match backend `VARIANT_VERSION` in watermarkVariants.js */
const WM_VARIANT_VERSION = 'v3';
const WM_VARIANT_FOLDER = `vrgeorgia/wm/${WM_VARIANT_VERSION}`;

/** Must match backend `DERIVED_VARIANT_VERSION` / presets in imageVariants.js */
const DERIVED_VARIANT_VERSION = 'v1';
const DERIVED_FOLDER = `vrgeorgia/derived/${DERIVED_VARIANT_VERSION}`;

const CF_THUMB = 'width=400,height=300,fit=cover,format=webp,quality=80';
const CF_LARGE = 'width=1600,fit=scale-down,format=webp,quality=80';

function resolveBaseUrl(path: string | null | undefined): string {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  return `${getApiBase()}${path}`;
}

function r2PublicBase(): string {
  return (process.env.NEXT_PUBLIC_R2_PUBLIC_BASE_URL || '').replace(/\/$/, '');
}

function cfImageOrigin(): string {
  return (process.env.NEXT_PUBLIC_CF_IMAGE_ORIGIN || '').replace(/\/$/, '');
}

/** Opt-in: CF Image Transformations free/quota plans return 429 and break galleries. */
function cfImageResizeEnabled(): boolean {
  const raw = (process.env.NEXT_PUBLIC_CF_IMAGE_RESIZE || '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

export function isR2MediaUrl(url: string): boolean {
  const base = r2PublicBase();
  return Boolean(base && url.startsWith(base));
}

/** Master listing file on R2. Public pages must not load this URL. */
export function isPropertyOriginalUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/^\/+/, '');
    if (!path.startsWith('vrgeorgia/properties/')) return false;
    const base = r2PublicBase();
    if (base && url.startsWith(`${base}/`)) return true;
    return parsed.hostname === 'media.vhome.ge' || parsed.hostname.endsWith('.r2.dev');
  } catch {
    return false;
  }
}

/** Already a public display copy (watermark, derived, or API media proxy). */
export function isPublicDisplayMediaUrl(url: string): boolean {
  if (!url) return false;
  return (
    url.includes('/vrgeorgia/wm/') ||
    url.includes('/vrgeorgia/derived/') ||
    url.includes('/api/media/panorama') ||
    url.includes('/api/media/watermarked') ||
    url.includes('/api/media/variant') ||
    url.includes('/api/media/raw')
  );
}

/**
 * Cloudflare Image Resizing URL.
 * Disabled unless NEXT_PUBLIC_CF_IMAGE_RESIZE=1 — otherwise return the original
 * media.vhome.ge URL (R2 public).
 */
export function applyCloudflareImageResize(absoluteUrl: string, options: string): string {
  if (!cfImageResizeEnabled()) return absoluteUrl;
  const origin = cfImageOrigin();
  if (!origin || !absoluteUrl.startsWith('http')) return absoluteUrl;
  return `${origin}/cdn-cgi/image/${options}/${absoluteUrl}`;
}

/** @deprecated — Cloudinary removed; returns URL unchanged. */
export function applyCloudinaryTransform(url: string, _transform?: string): string {
  return url;
}

/** Normalize like backend `variantKeyForSource` (origin + pathname only). */
export function normalizeMediaSourceUrl(absoluteUrl: string): string {
  const trimmed = String(absoluteUrl || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    return `${u.origin}${u.pathname}`;
  } catch {
    return trimmed;
  }
}

/**
 * Content-addressed watermark display URL on R2 (same key as API).
 * Returns '' when R2 public base is missing.
 */
export function directWatermarkDisplayUrl(absoluteUrl: string): string {
  const base = r2PublicBase();
  const normalized = normalizeMediaSourceUrl(absoluteUrl);
  if (!base || !normalized.startsWith('http')) return '';
  const hash = sha1Hex(normalized);
  return `${base}/${WM_VARIANT_FOLDER}/${hash}.webp`;
}

/** API hop — creates the R2 copy on first miss; also used for download=1. */
export function watermarkApiUrl(absoluteUrl: string, download = false): string {
  const q = new URLSearchParams({ url: absoluteUrl });
  if (download) q.set('download', '1');
  return `${getApiBase()}/api/media/watermarked?${q.toString()}`;
}

/**
 * Prefer direct R2 watermark; API only if we cannot build the key.
 * Missing objects: use `handleWatermarkImgError` / preload fallback to warm via API.
 */
function watermarkedDisplayUrl(absoluteUrl: string): string {
  return directWatermarkDisplayUrl(absoluteUrl) || watermarkApiUrl(absoluteUrl, false);
}

/** გადმოწერის URL — backend sharp watermark (full-size attachment). */
export function cloudinaryWatermarkedDownloadUrl(path: string | null | undefined): string {
  const base = resolveBaseUrl(path);
  if (!base) return '';
  if (!base.startsWith('http')) return base;
  if (!isPropertyOriginalUrl(base)) return base;
  return watermarkApiUrl(base, true);
}

/**
 * If direct R2 wm URL 404s, swap <img> to API (generate + 302 to R2).
 * Pass the original master media URL (not the wm URL).
 */
/** SSR can miss the error event if the image fails before hydration. */
export function recoverMissedWatermarkError(
  img: HTMLImageElement | null,
  sourceAbsoluteUrl: string
): void {
  if (!img || !img.complete || img.naturalWidth > 0) return;
  handleWatermarkImgError({ currentTarget: img }, sourceAbsoluteUrl);
}

export function handleWatermarkImgError(
  event: { currentTarget: HTMLImageElement },
  sourceAbsoluteUrl: string
): void {
  const img = event.currentTarget;
  if (!sourceAbsoluteUrl || img.dataset.wmFb === '1') return;
  if (img.src.includes('/api/media/watermarked')) return;
  img.dataset.wmFb = '1';
  img.removeAttribute('srcset');
  img.removeAttribute('sizes');
  if (isPropertyOriginalUrl(sourceAbsoluteUrl)) {
    img.src = watermarkApiUrl(sourceAbsoluteUrl, false);
    return;
  }
  // Public payloads now expose the wm URL, not the master. Ask the API to
  // create the missing copy instead of requesting the same 404 again.
  const failed = img.currentSrc || img.src || sourceAbsoluteUrl;
  if (failed.includes('/vrgeorgia/wm/')) {
    img.src = watermarkApiUrl(failed, false);
  }
}

export type DerivedPresetId = 'w400' | 'w800' | 'w1600';

function derivedPresetForVariant(variant: PropertyImageVariant): DerivedPresetId {
  return variant === 'large' ? 'w1600' : 'w400';
}

/** Content-addressed WebP display URL on R2 (same key as API). */
export function directDerivedDisplayUrl(
  absoluteUrl: string,
  presetId: DerivedPresetId
): string {
  const base = r2PublicBase();
  const normalized = normalizeMediaSourceUrl(absoluteUrl);
  if (!base || !normalized.startsWith('http')) return '';
  const hash = sha1Hex(normalized);
  return `${base}/${DERIVED_FOLDER}/${presetId}/${hash}.webp`;
}

export function derivedVariantApiUrl(
  absoluteUrl: string,
  presetId: DerivedPresetId
): string {
  const q = new URLSearchParams({
    url: absoluteUrl,
    preset: presetId,
    w: presetId === 'w400' ? '400' : presetId === 'w800' ? '800' : '1600',
  });
  return `${getApiBase()}/api/media/variant?${q.toString()}`;
}

/**
 * Missing WebP variant: show master immediately, warm API in background.
 */
export function handleDerivedImgError(
  event: { currentTarget: HTMLImageElement },
  sourceAbsoluteUrl: string,
  presetId: DerivedPresetId = 'w400'
): void {
  const img = event.currentTarget;
  if (!sourceAbsoluteUrl || img.dataset.derFb === '1') return;
  img.dataset.derFb = '1';
  if (isPublicDisplayMediaUrl(sourceAbsoluteUrl) || !isPropertyOriginalUrl(sourceAbsoluteUrl)) {
    return;
  }
  img.src = derivedVariantApiUrl(sourceAbsoluteUrl, presetId);
}

/**
 * Responsive `srcSet` for card thumbnails (R2 WebP variants, optional CF resize).
 */
export function propertyThumbSrcSet(
  path: string | null | undefined,
  options?: ResolvePropertyImageOptions
): string | undefined {
  const base = resolveBaseUrl(path);
  if (!base || options?.isPanorama || isPublicDisplayMediaUrl(base)) return undefined;

  if (isR2MediaUrl(base) && isPropertyOriginalUrl(base)) {
    const w400 = directDerivedDisplayUrl(base, 'w400');
    const w800 = directDerivedDisplayUrl(base, 'w800');
    if (w400 && w800) return `${w400} 400w, ${w800} 800w`;
  }

  if (isR2MediaUrl(base) && cfImageResizeEnabled() && cfImageOrigin()) {
    return [400, 800]
      .map((w) => {
        const h = Math.round((w * 3) / 4);
        const opts = `width=${w},height=${h},fit=cover,format=webp,quality=80`;
        return `${applyCloudflareImageResize(base, opts)} ${w}w`;
      })
      .join(', ');
  }

  return undefined;
}

/** Matching `sizes` for the listing grids (1 col mobile → 4 col desktop). */
export const PROPERTY_CARD_SIZES = '(max-width: 640px) 100vw, (max-width: 1024px) 50vw, (max-width: 1280px) 33vw, 320px';

/**
 * ობიექტის ფოტოს URL — Cloudflare R2 WebP derived (+ optional CF Image Resizing).
 * watermark: true → პირდაპირი R2 wm/v3 WebP (API მხოლოდ fallback / download).
 * Listing masters are never returned for display.
 */
export function resolvePropertyImageUrl(
  path: string | null | undefined,
  variant: PropertyImageVariant = 'original',
  options?: ResolvePropertyImageOptions
): string {
  const base = resolveBaseUrl(path);
  if (!base) return base;
  if (isPublicDisplayMediaUrl(base)) return base;

  if (options?.isPanorama) {
    return isPropertyOriginalUrl(base) ? panoramaDisplayUrl(base) : base;
  }

  if (isPropertyOriginalUrl(base)) {
    if (variant === 'thumb' || (variant === 'large' && options?.watermark !== true)) {
      const derived = directDerivedDisplayUrl(base, derivedPresetForVariant(variant === 'thumb' ? 'thumb' : 'large'));
      if (derived && options?.watermark !== true) return derived;
    }
    return watermarkedDisplayUrl(base);
  }

  if (variant === 'original') {
    return base;
  }

  if (options?.watermark === true && base.startsWith('http')) {
    return watermarkedDisplayUrl(base);
  }

  if (isR2MediaUrl(base) && (variant === 'thumb' || variant === 'large')) {
    const derived = directDerivedDisplayUrl(base, derivedPresetForVariant(variant));
    if (derived) return derived;
  }

  if (isR2MediaUrl(base) && cfImageResizeEnabled() && cfImageOrigin()) {
    return applyCloudflareImageResize(base, variant === 'thumb' ? CF_THUMB : CF_LARGE);
  }

  return base;
}

function panoramaDisplayUrl(absoluteUrl: string): string {
  if (!absoluteUrl || absoluteUrl.includes('/api/media/panorama')) return absoluteUrl;
  const q = new URLSearchParams({ url: absoluteUrl });
  return `${getApiBase()}/api/media/panorama?${q.toString()}`;
}
