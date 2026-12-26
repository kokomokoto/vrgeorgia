'use client';

import React from 'react';

import { resolveImageUrl } from '@/lib/api';
import {
  PROPERTY_CARD_SIZES,
  handleDerivedImgError,
  handleWatermarkImgError,
  propertyThumbSrcSet,
  recoverMissedWatermarkError,
} from '@/lib/imageUrl';
import { isPanoramaPhoto } from '@/lib/panorama';

type PropertyThumbImageProps = {
  photo: string;
  panoramaPhotos?: string[] | null;
  alt?: string;
  className?: string;
  width?: number;
  height?: number;
  loading?: 'eager' | 'lazy';
  fetchPriority?: 'high' | 'low' | 'auto';
  withSrcSet?: boolean;
  draggable?: boolean;
};

function isWatermarkPhoto(photo: string): boolean {
  return photo.includes('/vrgeorgia/wm/');
}

/** Listing thumb: R2 WebP first, master fallback + variant warm on miss. */
export function PropertyThumbImage({
  photo,
  panoramaPhotos,
  alt = '',
  className,
  width = 400,
  height = 300,
  loading = 'lazy',
  fetchPriority = 'auto',
  withSrcSet = false,
  draggable = false,
}: PropertyThumbImageProps) {
  const isPanorama = isPanoramaPhoto(photo, panoramaPhotos);
  const src = resolveImageUrl(photo, isPanorama ? undefined : 'thumb', { isPanorama });
  const watermarked = !isPanorama && (isWatermarkPhoto(photo) || isWatermarkPhoto(src));

  const recover = (img: HTMLImageElement | null) => {
    if (!img || isPanorama) return;
    if (watermarked) recoverMissedWatermarkError(img, photo);
  };

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      srcSet={withSrcSet && !isPanorama && !watermarked ? propertyThumbSrcSet(photo, { isPanorama }) : undefined}
      sizes={withSrcSet && !isPanorama && !watermarked ? PROPERTY_CARD_SIZES : undefined}
      width={width}
      height={height}
      alt={alt}
      loading={loading}
      fetchPriority={fetchPriority}
      decoding="async"
      className={className}
      draggable={draggable}
      ref={recover}
      onError={(e) => {
        if (isPanorama) return;
        if (watermarked) {
          handleWatermarkImgError(e, photo);
          return;
        }
        handleDerivedImgError(e, photo, 'w400');
      }}
    />
  );
}
