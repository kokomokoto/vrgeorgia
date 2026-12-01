'use client';

import React from 'react';
import { createPortal } from 'react-dom';
import { detectMediaKindFromUrl, needsExternalMediaResolve } from '@/lib/designMedia';
import { extractYouTubeVideoId, toYouTubeEmbedUrl } from '@/lib/youtubeEmbed';
import {
  ServiceCoverMedia,
  normalizeServiceMediaUrl,
  resolveServiceMediaUrl,
} from '@/components/services/ServiceCoverMedia';
import {
  servicesText,
  type ServiceProjectCompare,
  type ServiceProjectCompareSide,
  type ServicesLang,
} from '@/lib/servicesContent';

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

function useResolvedUrl(url: string) {
  const [resolved, setResolved] = React.useState(url);
  React.useEffect(() => {
    let cancelled = false;
    const normalized = normalizeServiceMediaUrl(url) || url;
    setResolved(normalized);
    if (!needsExternalMediaResolve(normalized)) return;
    void resolveServiceMediaUrl(normalized).then((next) => {
      if (!cancelled && next) setResolved(next);
    });
    return () => {
      cancelled = true;
    };
  }, [url]);
  return resolved;
}

function CompareLayer({
  side,
  className,
  withSound,
}: {
  side: ServiceProjectCompareSide;
  className?: string;
  withSound?: boolean;
}) {
  const url = useResolvedUrl(side.url);
  const kind = side.kind === 'video' || detectMediaKindFromUrl(url) === 'video' ? 'video' : 'image';
  const ytEmbed = toYouTubeEmbedUrl(url);
  const ytId = extractYouTubeVideoId(url);

  if (kind === 'video' && ytEmbed && ytId) {
    const mute = withSound ? '0' : '1';
    const src = `${ytEmbed}?autoplay=1&mute=${mute}&controls=0&loop=1&playlist=${ytId}&playsinline=1&rel=0&modestbranding=1`;
    return (
      <iframe
        title="compare-video"
        src={src}
        allow="autoplay; encrypted-media; picture-in-picture"
        allowFullScreen
        className={`pointer-events-none h-full w-full object-cover ${className || ''}`}
      />
    );
  }

  if (kind === 'video') {
    return (
      <video
        src={url}
        autoPlay
        muted={!withSound}
        loop
        playsInline
        className={`h-full w-full object-cover ${className || ''}`}
      />
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt="" className={`h-full w-full object-cover ${className || ''}`} draggable={false} />
  );
}

const DEFAULT_LABELS: Record<ServicesLang, { before: string; after: string }> = {
  ka: { before: 'იყო', after: 'გახდა' },
  en: { before: 'Before', after: 'After' },
  ru: { before: 'Было', after: 'Стало' },
};

export function BeforeAfterSlider({
  compare,
  lang,
  className,
  withSound = false,
  interactive = true,
}: {
  compare: ServiceProjectCompare;
  lang: ServicesLang;
  className?: string;
  withSound?: boolean;
  interactive?: boolean;
}) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [position, setPosition] = React.useState(50);
  const dragging = React.useRef(false);

  const labelBefore =
    servicesText(lang, compare.labelBefore) || DEFAULT_LABELS[lang].before;
  const labelAfter =
    servicesText(lang, compare.labelAfter) || DEFAULT_LABELS[lang].after;

  const setFromClientX = React.useCallback((clientX: number) => {
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    setPosition(clamp(((clientX - rect.left) / rect.width) * 100, 0, 100));
  }, []);

  React.useEffect(() => {
    if (!interactive) return;
    const onMove = (event: PointerEvent) => {
      if (!dragging.current) return;
      setFromClientX(event.clientX);
    };
    const onUp = () => {
      dragging.current = false;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [interactive, setFromClientX]);

  const startDrag = (event: React.PointerEvent) => {
    if (!interactive) return;
    event.preventDefault();
    dragging.current = true;
    setFromClientX(event.clientX);
  };

  return (
    <div
      ref={rootRef}
      className={`relative select-none overflow-hidden bg-slate-900 touch-none ${className || ''}`}
      onPointerDown={startDrag}
      role="img"
      aria-label={`${labelBefore} / ${labelAfter}`}
    >
      {/* After — full base */}
      <div className="absolute inset-0">
        <CompareLayer side={compare.after} withSound={withSound} />
      </div>
      {/* Before — clipped from the left by slider position */}
      <div
        className="absolute inset-0"
        style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
      >
        <CompareLayer side={compare.before} withSound={withSound} />
      </div>

      <span className="pointer-events-none absolute left-3 top-3 rounded-md bg-black/65 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-white">
        {labelBefore}
      </span>
      <span className="pointer-events-none absolute right-3 top-3 rounded-md bg-black/65 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-white">
        {labelAfter}
      </span>

      {/* Divider + handle */}
      <div
        className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-white shadow-[0_0_8px_rgba(0,0,0,0.45)]"
        style={{ left: `${position}%`, transform: 'translateX(-50%)' }}
      />
      <div
        className="absolute top-1/2 z-20 flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-white/95 text-slate-800 shadow-lg"
        style={{ left: `${position}%` }}
        aria-hidden
      >
        <span className="text-sm font-bold leading-none">↔</span>
      </div>
    </div>
  );
}

export function BeforeAfterLightbox({
  compare,
  lang,
  title,
  onClose,
}: {
  compare: ServiceProjectCompare;
  lang: ServicesLang;
  title?: string;
  onClose: () => void;
}) {
  const [ready, setReady] = React.useState(false);

  React.useEffect(() => {
    setReady(true);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!ready) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex flex-col bg-black/92"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3 text-white">
        <p className="truncate text-sm font-medium">{title || ''}</p>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg bg-white/15 px-3 py-1.5 text-sm font-semibold hover:bg-white/25"
        >
          ✕
        </button>
      </div>
      <div
        className="flex min-h-0 flex-1 items-center justify-center p-3 md:p-6"
        onClick={(event) => event.stopPropagation()}
      >
        <BeforeAfterSlider
          compare={compare}
          lang={lang}
          withSound
          className="aspect-[16/10] w-full max-w-5xl rounded-xl"
        />
      </div>
    </div>,
    document.body
  );
}

export function BeforeAfterThumb({
  compare,
  lang,
  className,
  onOpen,
}: {
  compare: ServiceProjectCompare;
  lang: ServicesLang;
  className?: string;
  onOpen?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`group relative block w-full overflow-hidden rounded-xl text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${className || ''}`}
    >
      <BeforeAfterSlider
        compare={compare}
        lang={lang}
        interactive={false}
        className="aspect-[16/10] w-full"
      />
      <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-3 py-2 text-[11px] font-semibold text-white opacity-90 transition group-hover:opacity-100">
        შეადარე სლაიდერით →
      </span>
    </button>
  );
}

/** Editor preview of one side */
export function CompareSidePreview({ url, kind }: { url: string; kind: 'image' | 'video' }) {
  if (!url) {
    return (
      <div className="flex aspect-video items-center justify-center rounded-lg bg-slate-100 text-xs text-slate-400 dark:bg-zinc-800">
        ცარიელი
      </div>
    );
  }
  return (
    <div className="relative overflow-hidden rounded-lg bg-slate-100 dark:bg-zinc-800">
      <ServiceCoverMedia url={url} mode="thumb" className="aspect-video w-full object-cover" />
      {kind === 'video' ? (
        <span className="absolute inset-0 flex items-center justify-center bg-black/30 text-white">▶</span>
      ) : null}
    </div>
  );
}
