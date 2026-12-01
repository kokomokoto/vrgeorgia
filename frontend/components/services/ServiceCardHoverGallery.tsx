'use client';

import React from 'react';
import { ServiceCoverMedia } from '@/components/services/ServiceCoverMedia';
import type { ServiceSection } from '@/lib/servicesContent';

/** Cover + project media + compares - unique URLs in order */
export function collectServiceCardMedia(section: ServiceSection): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | undefined | null) => {
    const url = String(raw || '').trim();
    if (!url || seen.has(url)) return;
    seen.add(url);
    urls.push(url);
  };

  push(section.imageUrl);
  for (const project of section.projects || []) {
    for (const item of project.media || []) push(item.url);
    for (const compare of project.compares || []) {
      push(compare.before?.url);
      push(compare.after?.url);
    }
  }
  return urls;
}

/** Narrow left/right hit strips for gallery switching; center keeps the card link. */
const EDGE_ZONE_CLASS =
  'absolute top-0 bottom-0 z-20 w-[16%] max-w-[2.75rem] min-w-[1.6rem]';

/**
 * Service card left media - edge taps switch gallery; center opens the service.
 */
export function ServiceCardHoverGallery({
  urls,
  gradient,
  icon,
}: {
  urls: string[];
  gradient: string;
  icon: React.ReactNode;
}) {
  const [index, setIndex] = React.useState(0);
  const [hovering, setHovering] = React.useState(false);
  const count = urls.length;
  const safeIndex = count ? ((index % count) + count) % count : 0;
  const current = count ? urls[safeIndex] : '';
  const urlsKey = urls.join('|');

  React.useEffect(() => {
    setIndex(0);
  }, [urlsKey]);

  const go = (next: number, event?: React.SyntheticEvent) => {
    event?.preventDefault();
    event?.stopPropagation();
    if (count <= 1) return;
    setIndex(((next % count) + count) % count);
  };

  if (!count) {
    return (
      <div
        className={`absolute inset-0 flex items-center justify-center bg-gradient-to-br ${gradient}`}
        aria-hidden
      >
        <div className="opacity-70">{icon}</div>
      </div>
    );
  }

  return (
    <div
      className="absolute inset-0"
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
      role="group"
      aria-label="media gallery"
    >
      <div className="absolute inset-0 transition duration-500 ease-out group-hover:scale-[1.04]">
        <ServiceCoverMedia
          key={current}
          url={current}
          mode="thumb"
          hoverPlay
          className="absolute inset-0 h-full w-full object-cover object-center"
        />
      </div>

      {count > 1 ? (
        <>
          <div
            className={`pointer-events-none absolute inset-x-1.5 top-1.5 z-10 flex gap-0.5 transition ${
              hovering ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            {urls.map((url, i) => (
              <span
                key={`${url}-${i}`}
                className={`h-0.5 flex-1 rounded-full ${
                  i === safeIndex ? 'bg-white' : 'bg-white/40'
                }`}
              />
            ))}
          </div>

          <button
            type="button"
            aria-label="previous"
            onClick={(event) => go(safeIndex - 1, event)}
            onMouseDown={(event) => event.stopPropagation()}
            className={`${EDGE_ZONE_CLASS} left-0 flex items-center justify-start pl-0.5`}
          >
            <span
              className={`pointer-events-none flex h-6 w-6 items-center justify-center rounded-full bg-black/55 text-xs font-bold text-white shadow transition ${
                hovering ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              ‹
            </span>
          </button>
          <button
            type="button"
            aria-label="next"
            onClick={(event) => go(safeIndex + 1, event)}
            onMouseDown={(event) => event.stopPropagation()}
            className={`${EDGE_ZONE_CLASS} right-0 flex items-center justify-end pr-0.5`}
          >
            <span
              className={`pointer-events-none flex h-6 w-6 items-center justify-center rounded-full bg-black/55 text-xs font-bold text-white shadow transition ${
                hovering ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              ›
            </span>
          </button>

          <span
            className={`pointer-events-none absolute bottom-1.5 right-1.5 z-10 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white transition ${
              hovering ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            {safeIndex + 1}/{count}
          </span>
        </>
      ) : null}
    </div>
  );
}
