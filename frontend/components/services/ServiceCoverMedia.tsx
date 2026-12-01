'use client';

import React from 'react';
import { resolveExternalMediaUrl } from '@/lib/api';
import {
  detectMediaKindFromUrl,
  externalMediaDisplayUrl,
  needsExternalMediaResolve,
  normalizeMediaUrlInput,
} from '@/lib/designMedia';
import { extractYouTubeVideoId, toYouTubeEmbedUrl } from '@/lib/youtubeEmbed';

export function normalizeServiceMediaUrl(raw: string): string | null {
  return normalizeMediaUrlInput(raw);
}

/** Resolve Tenor/Giphy page links to a direct CDN URL when needed. */
export async function resolveServiceMediaUrl(raw: string): Promise<string | null> {
  const url = normalizeServiceMediaUrl(raw);
  if (!url) return null;
  if (!needsExternalMediaResolve(url)) return url;
  try {
    const result = await resolveExternalMediaUrl(url);
    return result?.url || url;
  } catch {
    return url;
  }
}

/** After any click/key on the page, browsers allow unmuted media more often. */
function useMediaSoundUnlocked() {
  const [unlocked, setUnlocked] = React.useState(false);
  React.useEffect(() => {
    if (unlocked) return;
    const ac = new AbortController();
    const mark = () => setUnlocked(true);
    window.addEventListener('pointerdown', mark, { capture: true, signal: ac.signal });
    window.addEventListener('keydown', mark, { capture: true, signal: ac.signal });
    return () => ac.abort();
  }, [unlocked]);
  return unlocked;
}

function youtubeHoverEmbedSrc(url: string, withSound: boolean): string | null {
  const id = extractYouTubeVideoId(url);
  const embed = toYouTubeEmbedUrl(url);
  if (!id || !embed) return null;
  const mute = withSound ? '0' : '1';
  return `${embed}?autoplay=1&mute=${mute}&controls=0&loop=1&playlist=${id}&playsinline=1&rel=0&modestbranding=1`;
}

function youtubeFillEmbedSrc(url: string, withSound: boolean): string | null {
  const id = extractYouTubeVideoId(url);
  const embed = toYouTubeEmbedUrl(url);
  if (!id || !embed) return null;
  const mute = withSound ? '0' : '1';
  return `${embed}?autoplay=1&mute=${mute}&controls=1&playsinline=1&rel=0&modestbranding=1&fs=1`;
}

function CoverMediaInner({
  url,
  className,
  mode,
  alt,
  hoverPlay,
}: {
  url: string;
  className: string;
  mode: 'fill' | 'thumb';
  alt: string;
  hoverPlay: boolean;
}) {
  const kind = detectMediaKindFromUrl(url);
  const soundUnlocked = useMediaSoundUnlocked();
  const [hovering, setHovering] = React.useState(false);
  const videoRef = React.useRef<HTMLVideoElement>(null);

  React.useEffect(() => {
    if (!hoverPlay || kind !== 'video') return;
    const ytId = extractYouTubeVideoId(url);
    if (ytId) return;
    const el = videoRef.current;
    if (!el) return;
    if (hovering) {
      el.muted = !soundUnlocked;
      el.currentTime = 0;
      const play = el.play();
      if (play) {
        play.catch(() => {
          el.muted = true;
          el.play().catch(() => undefined);
        });
      }
    } else {
      el.pause();
      el.currentTime = 0;
      el.muted = true;
    }
  }, [hovering, hoverPlay, kind, soundUnlocked, url]);

  if (kind === 'video') {
    const display = externalMediaDisplayUrl('video', url);
    const ytId = extractYouTubeVideoId(url);

    if (ytId) {
      if (mode === 'thumb' && hoverPlay) {
        const embedSrc = youtubeHoverEmbedSrc(url, soundUnlocked);
        return (
          <div
            className="absolute inset-0"
            onMouseEnter={() => setHovering(true)}
            onMouseLeave={() => setHovering(false)}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={display.url}
              alt={alt}
              className={`${className}${hovering ? ' opacity-0' : ''}`}
            />
            {hovering && embedSrc ? (
              <iframe
                key={embedSrc}
                src={embedSrc}
                title={alt || 'YouTube'}
                className={`${className} pointer-events-none`}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                tabIndex={-1}
              />
            ) : null}
          </div>
        );
      }

      if (mode === 'thumb' || !display.embedUrl) {
        // eslint-disable-next-line @next/next/no-img-element
        return <img src={display.url} alt={alt} className={className} />;
      }

      const fillSrc = youtubeFillEmbedSrc(url, true) || display.embedUrl;
      return (
        <iframe
          key={fillSrc}
          src={fillSrc}
          title={alt || 'YouTube'}
          className={className}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
        />
      );
    }

    if (mode === 'thumb' && hoverPlay) {
      return (
        <div
          className="absolute inset-0"
          onMouseEnter={() => setHovering(true)}
          onMouseLeave={() => setHovering(false)}
        >
          <video
            ref={videoRef}
            src={url}
            className={`${className} pointer-events-none`}
            muted={!soundUnlocked}
            loop
            playsInline
            preload="metadata"
          />
        </div>
      );
    }

    return (
      <video
        src={url}
        className={`${className}${mode === 'thumb' ? ' pointer-events-none' : ''}`}
        muted={false}
        loop={mode === 'fill'}
        playsInline
        autoPlay={mode === 'fill'}
        controls={mode === 'fill'}
        preload="metadata"
        onLoadedData={(event) => {
          if (mode !== 'fill') return;
          const el = event.currentTarget;
          el.muted = false;
          const play = el.play();
          if (play) {
            play.catch(() => {
              el.muted = true;
              el.play().catch(() => undefined);
            });
          }
        }}
      />
    );
  }

  // image + gif
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt={alt} className={className} />;
}

/** Cover / card media from imageUrl — photo, GIF, direct video, or YouTube link */
export function ServiceCoverMedia({
  url,
  className = 'h-full w-full object-cover',
  mode = 'fill',
  alt = '',
  hoverPlay = false,
}: {
  url: string;
  className?: string;
  /** fill = full playback where possible; thumb = poster/thumbnail (safe inside links) */
  mode?: 'fill' | 'thumb';
  alt?: string;
  /** thumb + hover: play preview, leave → thumbnail again */
  hoverPlay?: boolean;
}) {
  const media = (url || '').trim();
  const [displayUrl, setDisplayUrl] = React.useState(media);

  React.useEffect(() => {
    let cancelled = false;
    if (!media) {
      setDisplayUrl('');
      return;
    }
    if (!needsExternalMediaResolve(media)) {
      setDisplayUrl(media);
      return;
    }
    setDisplayUrl(media);
    void resolveServiceMediaUrl(media).then((resolved) => {
      if (!cancelled && resolved) setDisplayUrl(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [media]);

  if (!displayUrl) return null;

  return (
    <CoverMediaInner
      url={displayUrl}
      className={className}
      mode={mode}
      alt={alt}
      hoverPlay={hoverPlay}
    />
  );
}