'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';

import { handleWatermarkImgError } from '@/lib/imageUrl';

type LightboxZoomImageProps = {
  src: string;
  alt: string;
  /** Original master media URL — used to fall back to /api/media/watermarked on R2 miss. */
  watermarkSourceUrl?: string;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  /** Fired when clicking letterbox/empty area around the photo (not the image itself). */
  onBackgroundClick?: () => void;
};

const MIN_SCALE = 1;
const MAX_SCALE = 4;
const SWIPE_MIN_DISTANCE = 48;

type TouchPoint = { clientX: number; clientY: number };

function touchDistance(a: TouchPoint, b: TouchPoint): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

function touchCenter(a: TouchPoint, b: TouchPoint): { x: number; y: number } {
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function LightboxZoomImage({
  src,
  alt,
  watermarkSourceUrl,
  onSwipeLeft,
  onSwipeRight,
  onBackgroundClick,
}: LightboxZoomImageProps) {
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  /** Layout size that fills the stage (contain) — may be larger than natural pixels. */
  const [fitSize, setFitSize] = useState<{ w: number; h: number } | null>(null);
  const transformRef = useRef({ scale: 1, x: 0, y: 0 });
  const pinchRef = useRef<{
    distance: number;
    scale: number;
    x: number;
    y: number;
  } | null>(null);
  const panRef = useRef<{ x: number; y: number; originX: number; originY: number } | null>(null);
  const swipeRef = useRef<{ x: number; y: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const updateFitSize = useCallback(() => {
    const container = containerRef.current;
    const img = imgRef.current;
    if (!container || !img) return;
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (nw <= 0 || nh <= 0) return;
    const cw = container.clientWidth;
    const ch = container.clientHeight;
    if (cw <= 0 || ch <= 0) return;
    // Upscale or downscale so the bitmap always touches at least one stage edge.
    const s = Math.min(cw / nw, ch / nh);
    const next = { w: Math.max(1, Math.round(nw * s)), h: Math.max(1, Math.round(nh * s)) };
    setFitSize((prev) =>
      prev && prev.w === next.w && prev.h === next.h ? prev : next
    );
  }, []);

  /**
   * Keep the zoomed bitmap inside the stage: when larger than the viewport,
   * edges cannot be dragged past the container; when smaller, pan is locked.
   */
  const clampPan = useCallback((nextScale: number, nextX: number, nextY: number) => {
    const container = containerRef.current;
    const img = imgRef.current;
    if (!container || !img) return { x: nextX, y: nextY };

    const cw = container.clientWidth;
    const ch = container.clientHeight;
    // Layout size (pre-transform) — CSS scale is applied separately.
    const iw = img.offsetWidth;
    const ih = img.offsetHeight;
    if (iw <= 0 || ih <= 0) return { x: nextX, y: nextY };

    const maxX = Math.max(0, (iw * nextScale - cw) / 2);
    const maxY = Math.max(0, (ih * nextScale - ch) / 2);
    return {
      x: clamp(nextX, -maxX, maxX),
      y: clamp(nextY, -maxY, maxY),
    };
  }, []);

  const applyTransform = useCallback(
    (nextScale: number, nextX: number, nextY: number) => {
      const s = clamp(nextScale, MIN_SCALE, MAX_SCALE);
      const pan = s <= 1.02 ? { x: 0, y: 0 } : clampPan(s, nextX, nextY);
      transformRef.current = { scale: s, x: pan.x, y: pan.y };
      setScale(s);
      setOffset({ x: pan.x, y: pan.y });
    },
    [clampPan]
  );

  const zoomAtPoint = useCallback(
    (clientX: number, clientY: number, zoomIn: boolean) => {
      const container = containerRef.current;
      if (!container) return;

      const zoomFactor = zoomIn ? 1.12 : 1 / 1.12;
      const { scale: s, x, y } = transformRef.current;
      const nextScale = clamp(s * zoomFactor, MIN_SCALE, MAX_SCALE);
      if (Math.abs(nextScale - s) < 0.001) return;

      const rect = container.getBoundingClientRect();
      const cx = clientX - rect.left - rect.width / 2;
      const cy = clientY - rect.top - rect.height / 2;
      const scaleDelta = nextScale / s;
      const nextX = x - cx * (scaleDelta - 1);
      const nextY = y - cy * (scaleDelta - 1);

      if (nextScale <= 1.05) {
        applyTransform(1, 0, 0);
      } else {
        applyTransform(nextScale, nextX, nextY);
      }
    },
    [applyTransform]
  );

  const resetTransform = useCallback(() => {
    applyTransform(1, 0, 0);
    pinchRef.current = null;
    panRef.current = null;
    swipeRef.current = null;
  }, [applyTransform]);

  useEffect(() => {
    resetTransform();
    // Recompute immediately — do not clear fitSize to null (avoids a frame at natural/tiny size).
    updateFitSize();
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth > 0) {
      updateFitSize();
    } else if (img && typeof img.decode === 'function') {
      void img.decode().then(updateFitSize).catch(() => updateFitSize());
    }
  }, [src, resetTransform, updateFitSize]);

  // Fit layout size to stage on load/resize; re-clamp pan when zoomed.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      updateFitSize();
      const { scale: s, x, y } = transformRef.current;
      if (s <= 1.02) return;
      applyTransform(s, x, y);
    });
    ro.observe(container);
    updateFitSize();
    return () => ro.disconnect();
  }, [applyTransform, updateFitSize, src]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      zoomAtPoint(e.clientX, e.clientY, e.deltaY < 0);
    };

    container.addEventListener('wheel', onWheel, { passive: false });
    return () => container.removeEventListener('wheel', onWheel);
  }, [zoomAtPoint]);

  const onTouchStart = useCallback((e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const distance = touchDistance(e.touches[0], e.touches[1]);
      const { scale: s, x, y } = transformRef.current;
      pinchRef.current = { distance, scale: s, x, y };
      panRef.current = null;
      swipeRef.current = null;
      return;
    }

    if (e.touches.length !== 1) return;
    const touch = e.touches[0];
    const { scale: s } = transformRef.current;

    if (s > 1.02) {
      panRef.current = {
        x: touch.clientX,
        y: touch.clientY,
        originX: transformRef.current.x,
        originY: transformRef.current.y,
      };
      swipeRef.current = null;
    } else {
      swipeRef.current = { x: touch.clientX, y: touch.clientY };
      panRef.current = null;
    }
    pinchRef.current = null;
  }, []);

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (e.touches.length === 2 && pinchRef.current) {
        e.preventDefault();
        const distance = touchDistance(e.touches[0], e.touches[1]);
        const ratio = distance / pinchRef.current.distance;
        const nextScale = clamp(pinchRef.current.scale * ratio, MIN_SCALE, MAX_SCALE);
        const center = touchCenter(e.touches[0], e.touches[1]);
        const rect = e.currentTarget.getBoundingClientRect();
        const cx = center.x - rect.left - rect.width / 2;
        const cy = center.y - rect.top - rect.height / 2;
        const scaleDelta = nextScale / pinchRef.current.scale;
        const nextX = pinchRef.current.x - cx * (scaleDelta - 1);
        const nextY = pinchRef.current.y - cy * (scaleDelta - 1);
        applyTransform(nextScale, nextX, nextY);
        return;
      }

      if (e.touches.length === 1 && panRef.current) {
        e.preventDefault();
        const touch = e.touches[0];
        const dx = touch.clientX - panRef.current.x;
        const dy = touch.clientY - panRef.current.y;
        applyTransform(
          transformRef.current.scale,
          panRef.current.originX + dx,
          panRef.current.originY + dy
        );
      }
    },
    [applyTransform]
  );

  const onTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      if (e.touches.length > 0) return;

      const { scale: s } = transformRef.current;
      if (s <= 1.05) {
        applyTransform(1, 0, 0);
      } else {
        // Snap back inside bounds after a fling/gesture.
        applyTransform(s, transformRef.current.x, transformRef.current.y);
      }

      if (s <= 1.02 && swipeRef.current) {
        const touch = e.changedTouches[0];
        if (!touch) {
          swipeRef.current = null;
          return;
        }
        const dx = touch.clientX - swipeRef.current.x;
        const dy = touch.clientY - swipeRef.current.y;
        if (Math.abs(dx) >= SWIPE_MIN_DISTANCE && Math.abs(dx) > Math.abs(dy)) {
          if (dx < 0) onSwipeLeft?.();
          else onSwipeRight?.();
        }
      }

      pinchRef.current = null;
      panRef.current = null;
      swipeRef.current = null;
    },
    [applyTransform, onSwipeLeft, onSwipeRight]
  );

  const onDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      const { scale: s } = transformRef.current;
      if (s > 1.05) {
        resetTransform();
        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const cx = e.clientX - rect.left - rect.width / 2;
      const cy = e.clientY - rect.top - rect.height / 2;
      applyTransform(2, -cx * 0.5, -cy * 0.5);
    },
    [applyTransform, resetTransform]
  );

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0 || transformRef.current.scale <= 1.02) return;
    e.preventDefault();
    panRef.current = {
      x: e.clientX,
      y: e.clientY,
      originX: transformRef.current.x,
      originY: transformRef.current.y,
    };
  }, []);

  const onMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (!panRef.current) return;
      e.preventDefault();
      const dx = e.clientX - panRef.current.x;
      const dy = e.clientY - panRef.current.y;
      applyTransform(
        transformRef.current.scale,
        panRef.current.originX + dx,
        panRef.current.originY + dy
      );
    },
    [applyTransform]
  );

  const endMousePan = useCallback(() => {
    if (panRef.current) {
      const { scale: s, x, y } = transformRef.current;
      applyTransform(s, x, y);
    }
    panRef.current = null;
  }, [applyTransform]);

  return (
    <div
      ref={containerRef}
      className={`relative flex h-full w-full touch-none items-center justify-center overflow-hidden ${
        scale > 1.02 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'
      }`}
      onClick={(e) => {
        // Empty letterbox around the bitmap → close (bubbles to dialog if handler absent).
        if (e.target !== e.currentTarget) return;
        if (transformRef.current.scale > 1.02) return;
        if (onBackgroundClick) {
          e.stopPropagation();
          onBackgroundClick();
        }
      }}
      onPointerUp={(e) => {
        // Same as onClick for pointer devices that miss click after pan threshold.
        if (!onBackgroundClick) return;
        if (e.button !== 0) return;
        if (transformRef.current.scale > 1.02) return;
        if (e.target !== e.currentTarget) return;
        e.stopPropagation();
        onBackgroundClick();
      }}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onDoubleClick={onDoubleClick}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={endMousePan}
      onMouseLeave={endMousePan}
    >
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        draggable={false}
        // Sized to contain-fit the stage (may upscale). Letterbox stays outside the img box.
        className="max-h-full max-w-full select-none object-contain will-change-transform"
        style={{
          width: fitSize ? `${fitSize.w}px` : 'auto',
          height: fitSize ? `${fitSize.h}px` : 'auto',
          transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
          transformOrigin: 'center center',
        }}
        onLoad={updateFitSize}
        onError={(e) => {
          if (watermarkSourceUrl) handleWatermarkImgError(e, watermarkSourceUrl);
        }}
        onClick={(e) => {
          // Keep zoom/pan gestures on the image; only letterbox closes.
          e.stopPropagation();
        }}
      />
    </div>
  );
}
