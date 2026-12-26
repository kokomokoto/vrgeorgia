import {
  isPropertyOriginalUrl,
  resolvePropertyImageUrl,
  watermarkApiUrl,
  type PropertyImageVariant,
} from './imageUrl';
import { isPanoramaPhoto } from './panorama';

function galleryVariant(photo: string, panoramaPhotos?: string[]): PropertyImageVariant {
  return isPanoramaPhoto(photo, panoramaPhotos) ? 'original' : 'large';
}

export function resolveGalleryPhotoUrl(photo: string, panoramaPhotos?: string[]): string {
  const variant = galleryVariant(photo, panoramaPhotos);
  return resolvePropertyImageUrl(photo, variant, {
    isPanorama: variant === 'original',
    watermark: variant !== 'original',
  });
}

function masterPhotoUrl(photo: string): string {
  return resolvePropertyImageUrl(photo, 'original');
}

function watermarkFallbackUrl(url: string, sourceAbsoluteUrl?: string): string {
  if (!url || url.includes('/api/media/watermarked')) return '';
  if (sourceAbsoluteUrl && isPropertyOriginalUrl(sourceAbsoluteUrl)) {
    return watermarkApiUrl(sourceAbsoluteUrl, false);
  }
  // Public pages only have the wm URL. Ask the API to create the missing copy.
  const failed = url.includes('/vrgeorgia/wm/')
    ? url
    : sourceAbsoluteUrl && sourceAbsoluteUrl.includes('/vrgeorgia/wm/')
      ? sourceAbsoluteUrl
      : '';
  return failed ? watermarkApiUrl(failed, false) : '';
}

/** Preload direct R2 wm URL; on miss, warm via API (creates variant). */
export function preloadImageUrl(url: string, sourceAbsoluteUrl?: string): Promise<void> {
  if (!url) return Promise.resolve();
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve();
    img.onerror = () => {
      const api = watermarkFallbackUrl(url, sourceAbsoluteUrl);
      if (!api) {
        resolve();
        return;
      }
      const retry = new Image();
      retry.onload = () => resolve();
      retry.onerror = () => resolve();
      retry.src = api;
    };
    img.src = url;
  });
}

/** ობიექტის გვერდი — ყველა ფოტო (large/360) წინასწარ, მთავარი პირველ რიგში */
export async function preloadPropertyGalleryPhotos(
  photos: string[],
  panoramaPhotos?: string[],
  mainIndex = 0
): Promise<void> {
  if (!photos.length) return;

  const safeMain = Math.min(Math.max(0, mainIndex), photos.length - 1);
  const main = photos[safeMain];
  await preloadImageUrl(
    resolveGalleryPhotoUrl(main, panoramaPhotos),
    isPanoramaPhoto(main, panoramaPhotos) ? undefined : masterPhotoUrl(main)
  );

  const rest = photos.filter((_, i) => i !== safeMain);
  await Promise.all(
    rest.map((photo) =>
      preloadImageUrl(
        resolveGalleryPhotoUrl(photo, panoramaPhotos),
        isPanoramaPhoto(photo, panoramaPhotos) ? undefined : masterPhotoUrl(photo)
      )
    )
  );
}

export function startPropertyGalleryPreload(
  photos: string[],
  panoramaPhotos?: string[],
  mainIndex = 0,
  onPhotoLoaded?: (photo: string) => void
): () => void {
  if (!photos.length) return () => {};

  let cancelled = false;
  const safeMain = Math.min(Math.max(0, mainIndex), photos.length - 1);

  const load = (photo: string) => {
    const url = resolveGalleryPhotoUrl(photo, panoramaPhotos);
    const source = isPanoramaPhoto(photo, panoramaPhotos)
      ? undefined
      : masterPhotoUrl(photo);
    const img = new Image();
    const done = () => {
      if (!cancelled) onPhotoLoaded?.(photo);
    };
    img.onload = done;
    img.onerror = () => {
      const api = watermarkFallbackUrl(url, source);
      if (api) {
        const retry = new Image();
        retry.onload = done;
        retry.onerror = done;
        retry.src = api;
        return;
      }
      done();
    };
    img.src = url;
  };

  load(photos[safeMain]);
  photos.forEach((photo, i) => {
    if (i !== safeMain) load(photo);
  });

  return () => {
    cancelled = true;
  };
}
