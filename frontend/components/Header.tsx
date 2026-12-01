'use client';

import Link from 'next/link';
import React from 'react';
import { useTranslation } from 'react-i18next';

import { BrandLogo } from './BrandLogo';
import { InstallAppMenuItem } from './InstallAppMenuItem';
import { LanguageSwitcher } from './LanguageSwitcher';
import { ThemeToggle } from './ThemeToggle';
import { useAuth } from './AuthProvider';
import { useCompare } from './CompareProvider';
import { useFavoriteCount } from './FavoriteButton';
import { useTheme } from './ThemeProvider';
import { isAdminRole, isAgentRole, isSearcherRole } from '@/lib/userRoles';
import { useLocalizeHref } from '@/lib/useSitePathname';
import { useHomeDesignOptional } from '@/components/home-design/HomeDesignContext';
import { DesignableBadge } from '@/components/home-design/DesignableBadge';
import {
  DEFAULT_HEADER,
  HEADER_ITEM_IDS,
  HEADER_ITEM_GAP_PX_DEFAULT,
  clampHeaderItemGapPx,
  clampHeaderPercent,
  clampOpacity,
  fitHeaderItemPositions,
  HEADER_POS_SPACE_WIDTH,
  headerFreeLayoutIsCramped,
  headerHasFreeLayout,
  headerItemPadPxById,
  resolveHeaderItemNoOverlap,
  resolveHeaderItemPos,
  resolveBrandLogoSize,
  ensureBrandLogoPosition,
  syncHeaderAccountSlotPositions,
  type HeaderItemId,
  type HeaderItemPos,
  type HeaderItemSizePct,
  type HeaderLayout,
} from '@/lib/homeDesignLayout';
import {
  liveHeaderOverlapOpts,
  measureHeaderItemSizes,
} from '@/lib/headerCanvasMeasure';
import {
  clearDesignSnapGuides,
  collectDesignSnapTargets,
  rectFromValues,
  setDesignSnapGuides,
  snapRectToTargets,
} from '@/lib/designSnap';
import { resolveActiveThemeMode } from '@/lib/themeModes';
import { resolveHeroImageUrls, revokeHeroUrls } from '@/lib/heroImageStorage';
import { clearHomeFiltersStorage } from '@/lib/homeFiltersStorage';
import {
  externalMediaDisplayUrl,
  type DesignMediaKind,
} from '@/lib/designMedia';
import { scaleDesignPx, useHomeDesignScale, DESIGN_WIDE_MIN_WIDTH } from '@/lib/useIsDesignDesktop';

const DRAG_THRESHOLD_PX = 3;

type HeaderBgMedia = {
  url?: string;
  kind?: DesignMediaKind;
  embedUrl?: string;
};

function useHeaderBgMedia(
  imageId?: string,
  mediaUrl?: string,
  mediaKind?: DesignMediaKind
): HeaderBgMedia | null {
  const [blob, setBlob] = React.useState<{ url: string; kind: DesignMediaKind } | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    let loaded: { id: string; url: string; kind: DesignMediaKind }[] = [];
    void (async () => {
      if (!imageId) {
        if (!cancelled) setBlob(null);
        return;
      }
      loaded = await resolveHeroImageUrls([imageId]);
      if (cancelled) {
        revokeHeroUrls(loaded);
        return;
      }
      const entry = loaded[0];
      setBlob(entry ? { url: entry.url, kind: entry.kind } : null);
    })();
    return () => {
      cancelled = true;
      revokeHeroUrls(loaded);
    };
  }, [imageId]);

  return React.useMemo(() => {
    if (mediaUrl) {
      const kind = mediaKind || 'image';
      const display = externalMediaDisplayUrl(kind, mediaUrl);
      return { url: display.url, kind, embedUrl: display.embedUrl };
    }
    if (imageId && blob) {
      return {
        url: blob.url,
        kind: blob.kind,
        embedUrl: blob.kind === 'video' ? blob.url : undefined,
      };
    }
    return null;
  }, [mediaUrl, mediaKind, imageId, blob]);
}

function HeaderBackgroundMedia({ media }: { media: HeaderBgMedia }) {
  if (media.kind === 'video' && media.embedUrl?.includes('youtube.com/embed')) {
    const src = media.embedUrl.includes('autoplay')
      ? media.embedUrl
      : `${media.embedUrl}${media.embedUrl.includes('?') ? '&' : '?'}autoplay=1&mute=1&controls=0`;
    return (
      <iframe
        src={src}
        title=""
        className="pointer-events-none absolute inset-0 h-full w-full scale-110 border-0"
        allow="autoplay; encrypted-media"
        tabIndex={-1}
      />
    );
  }

  if (media.kind === 'video') {
    return (
      <video
        src={media.embedUrl || media.url}
        className="pointer-events-none absolute inset-0 h-full w-full object-cover"
        autoPlay
        muted
        loop
        playsInline
        controls={false}
      />
    );
  }

  if (!media.url) return null;

  return (
    <div
      className="pointer-events-none absolute inset-0 bg-cover bg-center"
      style={{ backgroundImage: `url(${media.url})` }}
      aria-hidden
    />
  );
}

function resolveHeaderItemTextStyle(
  header: HeaderLayout | undefined,
  id: HeaderItemId
): React.CSSProperties {
  const custom = header?.itemStyles?.[id];
  const opacity = clampOpacity(custom?.opacity);
  if (id === 'brand') {
    const fontSize = custom?.fontSize ?? header?.brandFontSize ?? DEFAULT_HEADER.brandFontSize;
    const color = custom?.color?.trim() || header?.brandColor?.trim() || '';
    return {
      fontSize,
      ...(color ? { color } : {}),
      opacity,
    };
  }
  const fontSize = custom?.fontSize ?? header?.navFontSize ?? DEFAULT_HEADER.navFontSize;
  const color = custom?.color?.trim() || header?.navColor?.trim() || '';
  return {
    fontSize,
    ...(color ? { color } : {}),
    opacity,
  };
}

function useHeaderItemDrag(enabled: boolean) {
  const design = useHomeDesignOptional();
  const designRef = React.useRef(design);
  designRef.current = design;
  /** True while a header label is actively following the pointer (past drag threshold). */
  const [liveDragging, setLiveDragging] = React.useState(false);
  const dragRef = React.useRef<{
    itemId: HeaderItemId;
    host: HTMLElement;
    el: HTMLElement;
    pointerId: number;
    box: DOMRect;
    sizes: Partial<Record<HeaderItemId, HeaderItemSizePct>>;
    /** Pointer offset from item center, as % of header bar */
    grabDxPct: number;
    grabDyPct: number;
    startClientX: number;
    startClientY: number;
    /** Y locked at pointer-down (Shift = horizontal-only drag) */
    lockY: number;
    /** X locked at pointer-down (Alt = vertical-only drag) */
    lockX: number;
    /** Last axis lock during move — used when resolving overlap on pointer-up */
    axisLock: 'x' | 'y';
    historyStarted: boolean;
  } | null>(null);

  React.useEffect(() => {
    if (!enabled) return;

    const applyDragPoint = (
      clientX: number,
      clientY: number,
      _shiftKey: boolean,
      altKey: boolean,
      ctrlKey: boolean
    ) => {
      const designNow = designRef.current;
      if (!designNow || !dragRef.current) return;
      const drag = dragRef.current;
      const dist = Math.hypot(clientX - drag.startClientX, clientY - drag.startClientY);
      if (!drag.historyStarted) {
        if (dist < DRAG_THRESHOLD_PX) return;
        drag.historyStarted = true;
        designNow.beginHistoryGesture();
        // Drop fitted overlay so the label follows itemPositions live under the cursor.
        setLiveDragging(true);
      }
      const box = drag.host.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return;
      drag.box = box;
      const sizes = measureHeaderItemSizes(drag.host, box);
      drag.sizes = sizes;
      // Default = horizontal row. Alt = vertical only. Shift also keeps the row.
      const axisLock: 'x' | 'y' = altKey ? 'y' : 'x';
      drag.axisLock = axisLock;
      let x = clampHeaderPercent(((clientX - box.left) / box.width) * 100 - drag.grabDxPct, 50);
      let y = clampHeaderPercent(((clientY - box.top) / box.height) * 100 - drag.grabDyPct, 50);
      if (axisLock === 'x') y = drag.lockY;
      if (axisLock === 'y') x = drag.lockX;
      if (!ctrlKey) {
        const size = sizes[drag.itemId];
        const w = size ? (size.wPct / 100) * box.width : 1;
        const h = size ? (size.hPct / 100) * box.height : 1;
        const cx = box.left + (x / 100) * box.width;
        const cy = box.top + (y / 100) * box.height;
        // Only snap to the column/bar — sibling labels make a packed row feel glued shut.
        const snap = snapRectToTargets(
          rectFromValues(drag.itemId, cx - w / 2, cy - h / 2, Math.max(w, 1), Math.max(h, 1)),
          collectDesignSnapTargets('header', {
            headerItem: drag.itemId,
            skipHeaderSiblings: true,
          })
        );
        x = clampHeaderPercent(((cx + snap.dx - box.left) / box.width) * 100, 50);
        y = clampHeaderPercent(((cy + snap.dy - box.top) / box.height) * 100, 50);
        if (axisLock === 'x') y = drag.lockY;
        if (axisLock === 'y') x = drag.lockX;
        setDesignSnapGuides(snap.guides);
      } else {
        clearDesignSnapGuides();
      }

      const header = designNow.layout.header;
      const gapPx = clampHeaderItemGapPx(header.itemGapPx, HEADER_ITEM_GAP_PX_DEFAULT);
      // Invisible boundary: while dragging, stay at least gapPx from neighbors
      // (Ctrl = free placement — ignore the wall for this gesture).
      if (!ctrlKey && gapPx > 0) {
        const resolved = resolveHeaderItemNoOverlap(
          drag.itemId,
          { x, y },
          designNow.layout.header.itemPositions || {},
          {
            sizes,
            visibleIds: HEADER_ITEM_IDS.filter((id) => Boolean(sizes[id])),
            gapPx,
            padPxById: headerItemPadPxById(header.itemStyles),
            barW: box.width,
            barH: box.height,
            axisLock,
          }
        );
        x = resolved.x;
        y = resolved.y;
        if (axisLock === 'x') y = drag.lockY;
        if (axisLock === 'y') x = drag.lockX;
      }

      const prev = designNow.layout.header.itemPositions || {};
      // Only move the grabbed label — never re-seed the whole row from the DOM
      // (that used to rewrite every item and made the bar "jump").
      const visibleIds = HEADER_ITEM_IDS.filter((id) => Boolean(sizes[id]));
      designNow.updateHeader({
        itemPositions: syncHeaderAccountSlotPositions(
          { ...prev, [drag.itemId]: { x, y } },
          visibleIds
        ),
      });
    };

    const finishDrag = (pointerId?: number) => {
      const designNow = designRef.current;
      if (!designNow || !dragRef.current) return;
      const drag = dragRef.current;
      if (pointerId !== undefined && drag.pointerId !== pointerId) return;
      if (drag.historyStarted) {
        const box = drag.host.getBoundingClientRect();
        const header = designNow.layout.header;
        const gapPx = clampHeaderItemGapPx(header.itemGapPx, HEADER_ITEM_GAP_PX_DEFAULT);
        // Final settle against the invisible boundary (same as live drag).
        if (box.width > 0 && box.height > 0 && gapPx > 0) {
          const sizes = measureHeaderItemSizes(drag.host, box);
          const prev = header.itemPositions || {};
          const current = prev[drag.itemId];
          if (current) {
            const nextPos = resolveHeaderItemNoOverlap(drag.itemId, current, prev, {
              sizes,
              visibleIds: HEADER_ITEM_IDS.filter((id) => Boolean(sizes[id])),
              gapPx,
              padPxById: headerItemPadPxById(header.itemStyles),
              barW: box.width,
              barH: box.height,
              axisLock: drag.axisLock || 'x',
            });
            const locked =
              drag.axisLock === 'y'
                ? { x: current.x, y: nextPos.y }
                : { x: nextPos.x, y: current.y };
            designNow.updateHeader({
              itemPositions: syncHeaderAccountSlotPositions(
                { ...prev, [drag.itemId]: locked },
                HEADER_ITEM_IDS.filter((id) => Boolean(sizes[id]))
              ),
            });
          }
        }
        designNow.endHistoryGesture();
      }
      const el = drag.el;
      const pid = drag.pointerId;
      dragRef.current = null;
      setLiveDragging(false);
      designNow.setActiveEditParams(['posX', 'posY']);
      clearDesignSnapGuides();
      try {
        el.releasePointerCapture(pid);
      } catch {
        /* already released */
      }
    };

    const onMove = (e: PointerEvent) => {
      if (!dragRef.current || e.pointerId !== dragRef.current.pointerId) return;
      e.preventDefault();
      applyDragPoint(e.clientX, e.clientY, e.shiftKey, e.altKey, e.ctrlKey);
    };
    const onUp = (e: PointerEvent) => {
      finishDrag(e.pointerId);
    };
    window.addEventListener('pointermove', onMove, { capture: true });
    window.addEventListener('pointerup', onUp, { capture: true });
    window.addEventListener('pointercancel', onUp, { capture: true });
    window.addEventListener('lostpointercapture', onUp, { capture: true });
    return () => {
      window.removeEventListener('pointermove', onMove, { capture: true });
      window.removeEventListener('pointerup', onUp, { capture: true });
      window.removeEventListener('pointercancel', onUp, { capture: true });
      window.removeEventListener('lostpointercapture', onUp, { capture: true });
    };
  }, [enabled]);

  const onPointerDown = React.useCallback(
    (e: React.PointerEvent, itemId: HeaderItemId) => {
      const designNow = designRef.current;
      if (!enabled || !designNow) return;
      e.preventDefault();
      e.stopPropagation();

      // Always clear a stuck previous drag — otherwise the next label never receives moves.
      if (dragRef.current) {
        const prev = dragRef.current;
        dragRef.current = null;
        setLiveDragging(false);
        clearDesignSnapGuides();
        if (prev.historyStarted) {
          try {
            designNow.endHistoryGesture();
          } catch {
            /* ignore */
          }
        }
        try {
          prev.el.releasePointerCapture(prev.pointerId);
        } catch {
          /* already released */
        }
      }

      const host = (e.currentTarget as HTMLElement).closest('[data-header-canvas]');
      if (!(host instanceof HTMLElement)) return;
      const box = host.getBoundingClientRect();
      const start = resolveHeaderItemPos(designNow.layout.header.itemPositions, itemId);
      const el = e.currentTarget as HTMLElement;
      const r = el.getBoundingClientRect();
      const centerX = r.left + r.width / 2;
      const centerY = r.top + r.height / 2;
      dragRef.current = {
        itemId,
        host,
        el,
        pointerId: e.pointerId,
        box,
        sizes: measureHeaderItemSizes(host, box),
        grabDxPct: box.width > 0 ? ((e.clientX - centerX) / box.width) * 100 : 0,
        grabDyPct: box.height > 0 ? ((e.clientY - centerY) / box.height) * 100 : 0,
        startClientX: e.clientX,
        startClientY: e.clientY,
        lockY: start.y,
        lockX: start.x,
        axisLock: 'x',
        historyStarted: false,
      };
      designNow.setActiveEditParams(['posX', 'posY']);
      if (itemId === 'theme') {
        // Theme toggle opens the modes/colors editor (emoji + media), not header chrome.
        designNow.setSelectedId('theme');
        designNow.setSelectedHeaderItemId(null);
      } else {
        designNow.setSelectedId('header');
        designNow.setSelectedHeaderItemId(itemId);
      }
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* capture can fail on synthetic / already-released pointers */
      }
    },
    [enabled]
  );

  return { onPointerDown, dragRef, liveDragging };
}

function HeaderFreeItem({
  itemId,
  pos,
  designMode,
  selected,
  drag,
  children,
  className,
  style,
  as: Comp = 'div',
  href,
  onClick,
}: {
  itemId: HeaderItemId;
  pos: HeaderItemPos;
  designMode: boolean;
  selected?: boolean;
  drag: ReturnType<typeof useHeaderItemDrag>;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  as?: 'div' | 'a' | typeof Link;
  href?: string;
  onClick?: (e: React.MouseEvent) => void;
}) {
  const design = useHomeDesignOptional();
  const gapPx = clampHeaderItemGapPx(
    design?.layout.header.itemGapPx,
    HEADER_ITEM_GAP_PX_DEFAULT
  );
  const padPx = clampHeaderItemGapPx(
    design?.layout.header.itemStyles?.[itemId]?.padPx,
    0
  );
  // Half of the shared min-gap + this label’s pad = the invisible keep-out zone.
  const halo =
    designMode && gapPx + padPx > 0 ? Math.round(gapPx / 2) + padPx : 0;
  const commonClass = `pointer-events-auto ${className || ''} ${
    designMode
      ? `cursor-grab touch-none select-none ring-1 active:cursor-grabbing ${
          selected ? 'ring-2 ring-blue-600' : 'ring-blue-400/60'
        }`
      : ''
  }`.trim();

  const commonStyle: React.CSSProperties = {
    position: 'absolute',
    left: `${pos.x}%`,
    top: `${pos.y}%`,
    transform: 'translate(-50%, -50%)',
    display: 'flex',
    flexDirection: 'row',
    flexWrap: 'nowrap',
    alignItems: 'center',
    height: itemId === 'brandLogo' ? 'auto' : 36,
    minHeight: itemId === 'brandLogo' ? undefined : 36,
    lineHeight: 1,
    // Stable paint order by X — avoid one label permanently covering another when near
    zIndex: selected ? 40 : 5 + Math.round(pos.x),
    whiteSpace: 'nowrap',
    ...(halo > 0
      ? {
          boxShadow: `0 0 0 ${halo}px rgba(37, 99, 235, 0.12)`,
          outline: '1px dashed rgba(37, 99, 235, 0.45)',
          outlineOffset: `${halo}px`,
        }
      : null),
    ...style,
  };

  const dragHandlers = designMode
    ? {
        onPointerDown: (e: React.PointerEvent) => drag.onPointerDown(e, itemId),
        // <a>/<Link> is draggable by default — native URL-drag steals the gesture.
        draggable: false,
        onDragStart: (e: React.DragEvent) => e.preventDefault(),
      }
    : {};

  const content = designMode ? (
    // inline-flex keeps icon+label on one row (admin lock was stacking above the text).
    <span className="pointer-events-none inline-flex items-center gap-1 whitespace-nowrap">
      {children}
    </span>
  ) : (
    children
  );

  if (Comp === Link || Comp === 'a') {
    const Tag = Comp === Link ? Link : 'a';
    return (
      <Tag
        href={href || '#'}
        data-header-item={itemId}
        className={commonClass}
        style={commonStyle}
        onClick={onClick}
        {...dragHandlers}
      >
        {content}
      </Tag>
    );
  }

  return (
    <div
      data-header-item={itemId}
      className={commonClass}
      style={commonStyle}
      onClick={onClick}
      {...dragHandlers}
    >
      {content}
    </div>
  );
}

function NavCountBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span
      key={count}
      className="absolute -right-2.5 -top-2 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold leading-none text-white shadow-sm ring-2 ring-white animate-[header-badge-pop_0.35s_ease-out] dark:ring-zinc-950"
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

export function Header() {
  const { t, i18n } = useTranslation();
  const localizeHref = useLocalizeHref();
  const { user } = useAuth();
  const favoriteCount = useFavoriteCount();
  const { compareCount } = useCompare();
  const { theme, activeModeId } = useTheme();
  const design = useHomeDesignOptional();
  const designMode = design?.designMode ?? false;
  const selected = design?.selectedId === 'header';
  const selectedHeaderItemId = design?.selectedHeaderItemId ?? null;
  const headerLayout = design?.layout.header;

  const activeThemeMode = React.useMemo(() => {
    const modes = design?.layout.themeModes;
    if (!modes?.length) return null;
    return resolveActiveThemeMode(modes, activeModeId, theme);
  }, [design?.layout.themeModes, activeModeId, theme]);

  const headerBgMedia = useHeaderBgMedia(
    activeThemeMode?.headerBgImageId,
    activeThemeMode?.headerBgMediaUrl,
    activeThemeMode?.headerBgMediaKind
  );
  const hasHeaderMedia = Boolean(headerBgMedia?.url || headerBgMedia?.embedUrl);

  const [open, setOpen] = React.useState(false);

  const headerHRaw = headerLayout?.h ?? DEFAULT_HEADER.h;
  // Same reference as free-nav authoring (max-w-6xl column). Fonts must not
  // grow on 2K while gaps stay % of the full viewport — that stretched the bar.
  const designScale = useHomeDesignScale(HEADER_POS_SPACE_WIDTH);
  const fontScale = designScale;
  const headerH = scaleDesignPx(headerHRaw, designScale, 36);
  const itemPositions = headerLayout?.itemPositions;
  // Design Mode: never drop free-nav because labels got close — that felt like a total freeze
  // after dragging a second item. Public page may still fall back when the row is stacked.
  const freeLayoutUsable =
    headerHasFreeLayout(itemPositions) &&
    (designMode || !headerFreeLayoutIsCramped(itemPositions));
  const [navOverflow, setNavOverflow] = React.useState(false);
  const navOverflowRef = React.useRef(false);
  /**
   * Free-nav stays on for every xl+ width so 1080p and 2K share the same column rhythm.
   * Overflow used to flip to classic flex and made the bar look totally different per monitor.
   */
  const useFreeNav = freeLayoutUsable;
  const drag = useHeaderItemDrag(designMode);
  const itemPadKey = JSON.stringify(headerItemPadPxById(headerLayout?.itemStyles));
  const designRef = React.useRef(design);
  designRef.current = design;

  /** Public display may compress gaps to fit the column — never rewrite saved layout. */
  const [displayPositions, setDisplayPositions] = React.useState(itemPositions);

  const selectHeaderRoot = React.useCallback(() => {
    design?.setSelectedId('header');
    design?.setSelectedHeaderItemId(null);
  }, [design]);

  const selectHeaderItem = React.useCallback(
    (itemId: HeaderItemId) => {
      design?.setSelectedId('header');
      design?.setSelectedHeaderItemId(itemId);
    },
    [design]
  );

  React.useEffect(() => {
    document.documentElement.style.setProperty('--site-header-height', `${headerH}px`);
    return () => {
      document.documentElement.style.removeProperty('--site-header-height');
    };
  }, [headerH]);

  const heightDragRef = React.useRef<{
    startY: number;
    origH: number;
    historyStarted: boolean;
  } | null>(null);

  const onHeightPointerDown = (e: React.PointerEvent) => {
    if (!design || !designMode) return;
    e.preventDefault();
    e.stopPropagation();
    selectHeaderRoot();
    design.setActiveEditParams(['headerH']);
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    heightDragRef.current = {
      startY: e.clientY,
      origH: headerHRaw,
      historyStarted: false,
    };
  };

  const onHeightPointerMove = (e: React.PointerEvent) => {
    const d = heightDragRef.current;
    if (!d || !design) return;
    const dy = e.clientY - d.startY;
    if (!d.historyStarted) {
      if (Math.abs(dy) < DRAG_THRESHOLD_PX) return;
      design.beginHistoryGesture();
      d.historyStarted = true;
    }
    const rawDy = dy / Math.max(designScale, 0.05);
    design.updateHeader({ h: d.origH + rawDy });
  };

  const onHeightPointerUp = (e: React.PointerEvent) => {
    if (!heightDragRef.current || !design) return;
    const started = heightDragRef.current.historyStarted;
    heightDragRef.current = null;
    design.setActiveEditParams([]);
    if (started) design.endHistoryGesture();
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const handleLogoNavigate = (e: React.MouseEvent) => {
    e.preventDefault();
    // ლოგო = ახალი ძიება — შენახული ფილტრები/სორტი იშლება
    clearHomeFiltersStorage();
    window.location.href = localizeHref('/');
  };

  const handleBrandItemClick = (itemId: 'brand' | 'brandLogo') => (e: React.MouseEvent) => {
    if (designMode) {
      e.preventDefault();
      e.stopPropagation();
      selectHeaderItem(itemId);
      return;
    }
    handleLogoNavigate(e);
  };

  const appName = headerLayout?.brandLabel?.trim() || 'Vhome';
  const navLabel = (custom: string | undefined, key: string, fallback: string) => {
    const designed = custom?.trim() || '';
    const lang = (i18n.language || 'ka').split('-')[0];
    if (lang === 'ka' && designed) return designed;
    const value = t(key);
    return !value || value === key ? designed || fallback : value;
  };
  const uploadText = navLabel(headerLayout?.uploadLabel, 'upload', 'განცხადების დამატება');
  const loginText = navLabel(headerLayout?.loginLabel, 'login', 'შესვლა');
  const favoritesText = navLabel(headerLayout?.favoritesLabel, 'favorites', 'ფავორიტები');
  const compareText = navLabel(headerLayout?.compareLabel, 'compare', 'შედარება');
  const agentsText = navLabel(headerLayout?.agentsLabel, 'agents', 'აგენტები');
  const servicesNavText = navLabel(headerLayout?.servicesLabel, 'services_nav', 'მომსახურება');
  const aboutNavText = navLabel(headerLayout?.aboutLabel, 'about_nav', 'შესახებ');
  const profileText = navLabel(headerLayout?.profileLabel, 'profile', 'პროფილი');
  const adminText = navLabel(headerLayout?.adminLabel, 'admin_panel', 'ადმინ პანელი');
  const isAdmin = isAdminRole(user?.role);
  const isAgent = isAgentRole(user?.role);
  const isSearcher = isSearcherRole(user?.role);

  React.useLayoutEffect(() => {
    if (!freeLayoutUsable) {
      navOverflowRef.current = false;
      setNavOverflow(false);
      setDisplayPositions(itemPositions);
      return;
    }
    // Design Mode: exact saved coordinates (editable).
    if (designMode) {
      navOverflowRef.current = false;
      setNavOverflow(false);
      setDisplayPositions(itemPositions);
      return;
    }

    let cancelled = false;
    let raf = 0;
    let emptyTries = 0;
    const run = () => {
      if (cancelled) return;
      if (window.innerWidth < DESIGN_WIDE_MIN_WIDTH) {
        setDisplayPositions(itemPositions);
        return;
      }
      const header = designRef.current?.layout.header;
      const opts = liveHeaderOverlapOpts(header);
      if (!opts?.visibleIds?.length) {
        if (emptyTries < 10) {
          emptyTries += 1;
          raf = requestAnimationFrame(run);
        } else {
          setDisplayPositions(itemPositions);
        }
        return;
      }
      emptyTries = 0;
      const host = document.querySelector('[data-header-canvas]');
      if (!(host instanceof HTMLElement)) {
        setDisplayPositions(itemPositions);
        return;
      }
      const box = host.getBoundingClientRect();
      if (box.width <= 0) return;
      const seeded = { ...(header?.itemPositions || {}) };
      if (!user && seeded.profile) {
        seeded.login = { ...seeded.profile };
      }
      const fitted = fitHeaderItemPositions(seeded, opts);
      // Always stay on free-nav; only the on-screen coords may compress.
      setDisplayPositions(fitted.positions);
      navOverflowRef.current = false;
      setNavOverflow(false);
    };
    run();
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = requestAnimationFrame(run);
      });
    };
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    void document.fonts?.ready?.then(() => {
      if (!cancelled) schedule();
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
    };
  }, [
    designMode,
    freeLayoutUsable,
    user,
    isAdmin,
    itemPositions,
    itemPadKey,
    headerHRaw,
    headerLayout?.itemGapPx,
    i18n.language,
    fontScale,
  ]);

  const brandFontSize = scaleDesignPx(
    headerLayout?.brandFontSize ?? DEFAULT_HEADER.brandFontSize,
    fontScale,
    16
  );
  const brandLogoSize = scaleDesignPx(resolveBrandLogoSize(headerLayout), fontScale, 22);
  const navFontSize = scaleDesignPx(
    headerLayout?.navFontSize ?? DEFAULT_HEADER.navFontSize,
    fontScale,
    13
  );
  const brandColor = headerLayout?.brandColor?.trim() || '';
  const navColor = headerLayout?.navColor?.trim() || '';
  const navStyle: React.CSSProperties = {
    fontSize: navFontSize,
    ...(navColor ? { color: navColor } : {}),
  };
  const brandStyle: React.CSSProperties = {
    fontSize: brandFontSize,
    ...(brandColor ? { color: brandColor } : {}),
  };
  const itemStyle = (id: HeaderItemId) => {
    const base = resolveHeaderItemTextStyle(headerLayout, id);
    if (typeof base.fontSize === 'number') {
      const minPx = id === 'brand' || id === 'brandLogo' ? 16 : 13;
      return { ...base, fontSize: scaleDesignPx(base.fontSize, fontScale, minPx) };
    }
    return base;
  };

  const onDesignItemClick = (itemId: HeaderItemId) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    selectHeaderItem(itemId);
  };

  const uploadLinkClass =
    isAgent || isAdmin
      ? 'font-medium text-green-600 hover:text-green-700 dark:text-green-400 dark:hover:text-green-300'
      : 'text-slate-800 hover:text-blue-700 dark:text-zinc-200 dark:hover:text-amber-400';

  const headerCssVars = {
    ...(navColor ? ({ ['--theme-header-text']: navColor } as React.CSSProperties) : {}),
    ...(brandColor ? ({ ['--theme-accent']: brandColor } as React.CSSProperties) : {}),
  };

  const pos = (id: HeaderItemId) => {
    // Design Mode: saved coords. Public: may use column-fit display coords.
    const rawSource = designMode ? itemPositions : displayPositions || itemPositions;
    const source = ensureBrandLogoPosition(rawSource);
    if (!designMode && !user && id === 'login') {
      const loginPos = resolveHeaderItemPos(source, 'login');
      const profilePos = source?.profile;
      if (profilePos) return profilePos;
      return loginPos;
    }
    return resolveHeaderItemPos(source, id);
  };

  const brandLogoOpacity = clampOpacity(headerLayout?.itemStyles?.brandLogo?.opacity);
  const showBrandLogo = designMode || brandLogoOpacity > 0.02;

  const freeNavItems = (
    <>
      {showBrandLogo ? (
        <HeaderFreeItem
          itemId="brandLogo"
          pos={pos('brandLogo')}
          designMode={designMode}
          selected={selectedHeaderItemId === 'brandLogo'}
          drag={drag}
          as="a"
          href={localizeHref('/')}
          onClick={handleBrandItemClick('brandLogo')}
          className="inline-flex items-center justify-center leading-none"
          style={{ opacity: brandLogoOpacity }}
        >
          <BrandLogo sizePx={brandLogoSize} />
        </HeaderFreeItem>
      ) : null}

      <HeaderFreeItem
        itemId="brand"
        pos={pos('brand')}
        designMode={designMode}
        selected={selectedHeaderItemId === 'brand'}
        drag={drag}
        as="a"
        href={localizeHref('/')}
        onClick={handleBrandItemClick('brand')}
        className="font-semibold leading-none"
        style={itemStyle('brand')}
      >
        <span data-theme-brand>{appName}</span>
      </HeaderFreeItem>

      <HeaderFreeItem
        itemId="services"
        pos={pos('services')}
        designMode={designMode}
        selected={selectedHeaderItemId === 'services'}
        drag={drag}
        as={Link}
        href="/services"
        className="flex items-center gap-1"
        style={itemStyle('services')}
        onClick={designMode ? onDesignItemClick('services') : undefined}
      >
        <span data-theme-nav className="flex items-center gap-1">
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"
            />
          </svg>
          {servicesNavText}
        </span>
      </HeaderFreeItem>

      <HeaderFreeItem
        itemId="about"
        pos={pos('about')}
        designMode={designMode}
        selected={selectedHeaderItemId === 'about'}
        drag={drag}
        as={Link}
        href="/about"
        style={itemStyle('about')}
        onClick={designMode ? onDesignItemClick('about') : undefined}
      >
        <span data-theme-nav>{aboutNavText}</span>
      </HeaderFreeItem>

      <HeaderFreeItem
        itemId="agents"
        pos={pos('agents')}
        designMode={designMode}
        selected={selectedHeaderItemId === 'agents'}
        drag={drag}
        as={Link}
        href="/agents"
        className="flex items-center gap-1"
        style={itemStyle('agents')}
        onClick={designMode ? onDesignItemClick('agents') : undefined}
      >
        <span data-theme-nav className="flex items-center gap-1">
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"
            />
          </svg>
          {agentsText}
        </span>
      </HeaderFreeItem>

      {!isSearcher ? (
      <HeaderFreeItem
        itemId="upload"
        pos={pos('upload')}
        designMode={designMode}
        selected={selectedHeaderItemId === 'upload'}
        drag={drag}
        as={Link}
        href="/upload"
        className={uploadLinkClass}
        style={
          isAgent || isAdmin
            ? { fontSize: itemStyle('upload').fontSize }
            : itemStyle('upload')
        }
        onClick={designMode ? onDesignItemClick('upload') : undefined}
      >
        {uploadText}
      </HeaderFreeItem>
      ) : null}

      <HeaderFreeItem
        itemId="favorites"
        pos={pos('favorites')}
        designMode={designMode}
        selected={selectedHeaderItemId === 'favorites'}
        drag={drag}
        as={Link}
        href="/favorites"
        className="flex items-center gap-1"
        style={itemStyle('favorites')}
        onClick={designMode ? onDesignItemClick('favorites') : undefined}
      >
        <span data-theme-nav className="flex items-center gap-1">
          <span className="relative inline-flex">
            <svg className="h-4 w-4" fill="currentColor" viewBox="0 0 24 24">
              <path d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" />
            </svg>
            <NavCountBadge count={favoriteCount} />
          </span>
          {favoritesText}
        </span>
      </HeaderFreeItem>

      <HeaderFreeItem
        itemId="compare"
        pos={pos('compare')}
        designMode={designMode}
        selected={selectedHeaderItemId === 'compare'}
        drag={drag}
        as={Link}
        href="/compare"
        className="flex items-center gap-1"
        style={itemStyle('compare')}
        onClick={designMode ? onDesignItemClick('compare') : undefined}
      >
        <span data-theme-nav className="flex items-center gap-1">
          <span className="relative inline-flex">
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"
              />
            </svg>
            <NavCountBadge count={compareCount} />
          </span>
          {compareText}
        </span>
      </HeaderFreeItem>

      {!user ? (
        <HeaderFreeItem
          itemId="login"
          pos={pos('login')}
          designMode={designMode}
          selected={selectedHeaderItemId === 'login'}
          drag={drag}
          as={Link}
          href="/login"
          className="font-medium"
          style={itemStyle('login')}
          onClick={designMode ? onDesignItemClick('login') : undefined}
        >
          <span data-theme-nav>{loginText}</span>
        </HeaderFreeItem>
      ) : (
        <>
          <HeaderFreeItem
            itemId="profile"
            pos={pos('profile')}
            designMode={designMode}
            selected={selectedHeaderItemId === 'profile'}
            drag={drag}
            as={Link}
            href="/profile"
            className="font-medium"
            style={itemStyle('profile')}
            onClick={designMode ? onDesignItemClick('profile') : undefined}
          >
            <span data-theme-nav>{profileText}</span>
          </HeaderFreeItem>

          {isAdmin ? (
            <HeaderFreeItem
              itemId="admin"
              pos={pos('admin')}
              designMode={designMode}
              selected={selectedHeaderItemId === 'admin'}
              drag={drag}
              as={Link}
              href="/admin"
              className="flex items-center gap-1 font-semibold text-rose-600 hover:text-rose-700 dark:text-rose-400"
              style={{ fontSize: itemStyle('admin').fontSize }}
              onClick={designMode ? onDesignItemClick('admin') : undefined}
            >
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <svg
                  className="h-4 w-4 shrink-0"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  aria-hidden
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
                  />
                </svg>
                {adminText}
              </span>
            </HeaderFreeItem>
          ) : null}
        </>
      )}

      <HeaderFreeItem
        itemId="theme"
        pos={pos('theme')}
        designMode={designMode}
        selected={design?.selectedId === 'theme' || selectedHeaderItemId === 'theme'}
        drag={drag}
        style={itemStyle('theme')}
        onClick={
          designMode
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                design?.setSelectedId('theme');
                design?.setSelectedHeaderItemId(null);
              }
            : undefined
        }
      >
        <ThemeToggle />
      </HeaderFreeItem>

      <HeaderFreeItem
        itemId="language"
        pos={pos('language')}
        designMode={designMode}
        selected={selectedHeaderItemId === 'language'}
        drag={drag}
        style={itemStyle('language')}
        onClick={designMode ? onDesignItemClick('language') : undefined}
      >
        <span className={designMode ? 'pointer-events-none' : undefined}>
          <LanguageSwitcher />
        </span>
      </HeaderFreeItem>
    </>
  );

  return (
    <header
      data-site-header
      data-designable="header"
      data-header-has-media={hasHeaderMedia ? 'true' : undefined}
      className="sticky top-0 z-40 box-border overflow-visible border-b border-slate-200/80 bg-white/85 backdrop-blur-md dark:border-zinc-800/80 dark:backdrop-blur-md relative"
      style={{
        height: headerH,
        ...headerCssVars,
        opacity: clampOpacity(headerLayout?.opacity),
        outline: designMode
          ? selected
            ? '2px solid #2563eb'
            : '1px dashed #94a3b8'
          : undefined,
        outlineOffset: designMode ? -2 : undefined,
        cursor: designMode ? 'pointer' : undefined,
      }}
      onClick={
        designMode
          ? (e) => {
              const t = e.target as HTMLElement;
              // Keep item selection when clicking a free-nav chip / logo / control.
              if (t.closest('a, button, select, input, textarea, label, [data-header-item]')) {
                return;
              }
              e.preventDefault();
              e.stopPropagation();
              selectHeaderRoot();
            }
          : undefined
      }
    >
      {hasHeaderMedia && headerBgMedia ? (
        <>
          <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden" aria-hidden>
            <HeaderBackgroundMedia media={headerBgMedia} />
          </div>
          <div data-header-bg-tint className="pointer-events-none absolute inset-0 z-[1]" aria-hidden />
        </>
      ) : null}

      {/* Free layout — xl+ only; positions = % of max-w-6xl column (same on 1080p and 2K). */}
      {useFreeNav ? (
        <div className="pointer-events-none absolute inset-0 z-[2] hidden xl:block">
          <div
            data-header-canvas
            className="relative mx-auto h-full w-full max-w-6xl"
          >
            {designMode ? (
              <DesignableBadge id="header" selected={selected} placement="inside" />
            ) : null}
            {freeNavItems}
          </div>
        </div>
      ) : null}

      {/* Classic flex — xl+ only (below xl: hamburger — no crushed nav) */}
      {!useFreeNav ? (
        <div className="relative z-[2] mx-auto hidden h-full max-w-6xl items-center justify-between gap-3 px-4 xl:flex">
          {designMode ? (
            <DesignableBadge id="header" selected={selected} placement="inside" />
          ) : null}
          <div className="flex min-w-0 shrink-0 items-center gap-3">
            <a
              href={localizeHref('/')}
              onClick={designMode ? undefined : handleLogoNavigate}
              data-theme-brand
              className={`inline-flex cursor-pointer items-center gap-2 font-semibold leading-none ${
                designMode ? 'pointer-events-auto relative z-10' : ''
              }`}
              style={brandStyle}
            >
              <span
                role={designMode ? 'button' : undefined}
                tabIndex={designMode ? 0 : undefined}
                data-header-item="brandLogo"
                className={
                  designMode
                    ? `pointer-events-auto relative z-10 inline-flex cursor-grab touch-none select-none ring-1 active:cursor-grabbing ${
                        selectedHeaderItemId === 'brandLogo'
                          ? 'ring-2 ring-blue-600'
                          : 'ring-blue-400/60'
                      }`
                    : undefined
                }
                onClick={
                  designMode
                    ? (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        selectHeaderItem('brandLogo');
                      }
                    : undefined
                }
              >
                <BrandLogo sizePx={brandLogoSize} />
              </span>
              <span
                role={designMode ? 'button' : undefined}
                tabIndex={designMode ? 0 : undefined}
                data-header-item="brand"
                className={
                  designMode
                    ? `pointer-events-auto relative z-10 cursor-grab touch-none select-none ring-1 active:cursor-grabbing ${
                        selectedHeaderItemId === 'brand'
                          ? 'ring-2 ring-blue-600'
                          : 'ring-blue-400/60'
                      }`
                    : undefined
                }
                onClick={
                  designMode
                    ? (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        selectHeaderItem('brand');
                      }
                    : undefined
                }
              >
                {appName}
              </span>
            </a>
          </div>
          <nav
            className={`flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 ${
              designMode ? 'pointer-events-auto' : ''
            }`}
          >
            <Link href="/services" data-theme-nav className="flex items-center gap-1" style={navStyle}>
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"
                />
              </svg>
              {servicesNavText}
            </Link>
            <Link href="/about" data-theme-nav style={navStyle}>
              {aboutNavText}
            </Link>
            <Link href="/agents" data-theme-nav className="flex items-center gap-1" style={navStyle}>
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
              </svg>
              {agentsText}
            </Link>
            {!isSearcher ? (
            <Link
              href="/upload"
              className={uploadLinkClass}
              style={isAgent || isAdmin ? { fontSize: navFontSize } : navStyle}
              {...(isAgent || isAdmin ? {} : { 'data-theme-nav': true })}
            >
              {uploadText}
            </Link>
            ) : null}
            <Link href="/favorites" data-theme-nav className="flex items-center gap-1" style={navStyle}>
              <span className="relative inline-flex">
                <svg className="h-4 w-4" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" />
                </svg>
                <NavCountBadge count={favoriteCount} />
              </span>
              {favoritesText}
            </Link>
            <Link href="/compare" data-theme-nav className="flex items-center gap-1" style={navStyle}>
              <span className="relative inline-flex">
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"
                  />
                </svg>
                <NavCountBadge count={compareCount} />
              </span>
              {compareText}
            </Link>
            {!user ? (
              <Link href="/login" data-theme-nav className="font-medium" style={navStyle}>
                {loginText}
              </Link>
            ) : (
              <>
                <Link href="/profile" data-theme-nav className="font-medium" style={navStyle}>
                  {profileText}
                </Link>
                {isAdmin && (
                  <Link
                    href="/admin"
                    className="flex items-center gap-1 font-semibold text-rose-600 hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-300"
                    style={{ fontSize: navFontSize }}
                  >
                    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                    </svg>
                    {adminText}
                  </Link>
                )}
              </>
            )}
            <ThemeToggle />
            <LanguageSwitcher />
          </nav>
        </div>
      ) : null}

      {/* Compact bar — below xl (hamburger; avoids crushed classic/free nav) */}
      <div className="relative z-[2] mx-auto flex h-full max-w-6xl items-center justify-between gap-3 px-4 xl:hidden">
        {designMode ? (
          <DesignableBadge id="header" selected={selected} placement="inside" />
        ) : null}
        <a
          href={localizeHref('/')}
          onClick={designMode ? undefined : handleLogoNavigate}
          data-theme-brand
          className="inline-flex cursor-pointer items-center gap-2 font-semibold leading-none"
          style={brandStyle}
        >
          <BrandLogo sizePx={brandLogoSize} />
          {appName}
        </a>
        <div className="flex items-center gap-3">
          <span
            className={designMode ? 'cursor-pointer rounded-md ring-1 ring-blue-400/50' : undefined}
            onClick={
              designMode
                ? (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    design?.setSelectedId('theme');
                    design?.setSelectedHeaderItemId(null);
                  }
                : undefined
            }
          >
            <ThemeToggle />
          </span>
          <span
            className={designMode ? 'cursor-pointer rounded-md ring-1 ring-blue-400/50' : undefined}
            onClick={designMode ? onDesignItemClick('language') : undefined}
          >
            <LanguageSwitcher />
          </span>
          <button
            className="inline-flex h-9 min-w-9 items-center justify-center rounded-lg border border-slate-200 bg-white px-2.5 leading-none text-slate-800 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-200"
            style={{ fontSize: navFontSize }}
            onClick={() => setOpen((v) => !v)}
            aria-label="Menu"
          >
            ☰
          </button>
        </div>
      </div>

      {open && (
        <div
          data-theme-surface
          className="absolute left-0 right-0 top-full z-50 border-b border-t border-slate-200 bg-white shadow-lg xl:hidden dark:border-zinc-700 dark:bg-zinc-950"
          style={{ ...headerCssVars }}
        >
          <div className="mx-auto flex max-w-6xl flex-col gap-1 px-4 py-3">
            <Link href="/services" data-theme-nav onClick={() => setOpen(false)} className="flex flex-row items-center gap-2 py-2" style={navStyle}>
              {servicesNavText}
            </Link>
            <Link href="/about" data-theme-nav onClick={() => setOpen(false)} className="py-2" style={navStyle}>
              {aboutNavText}
            </Link>
            <Link href="/agents" data-theme-nav onClick={() => setOpen(false)} className="flex flex-row items-center gap-2 py-2" style={navStyle}>
              {agentsText}
            </Link>
            {!isSearcher ? (
            <Link
              href="/upload"
              onClick={() => setOpen(false)}
              className={`${uploadLinkClass} py-2`}
              style={isAgent || isAdmin ? { fontSize: navFontSize } : navStyle}
            >
              {uploadText}
            </Link>
            ) : null}
            <Link href="/favorites" data-theme-nav onClick={() => setOpen(false)} className="flex items-center gap-2 py-2" style={navStyle}>
              <span className="relative inline-flex">
                <svg className="h-4 w-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" />
                </svg>
                <NavCountBadge count={favoriteCount} />
              </span>
              {favoritesText}
            </Link>
            <Link href="/compare" data-theme-nav onClick={() => setOpen(false)} className="flex items-center gap-2 py-2" style={navStyle}>
              <span className="relative inline-flex">
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                </svg>
                <NavCountBadge count={compareCount} />
              </span>
              {compareText}
            </Link>
            {!user ? (
              <Link href="/login" data-theme-nav onClick={() => setOpen(false)} className="py-2 font-medium" style={navStyle}>
                {loginText}
              </Link>
            ) : (
              <>
                <Link href="/profile" data-theme-nav onClick={() => setOpen(false)} className="py-2 font-medium" style={navStyle}>
                  {profileText}
                </Link>
                {isAdmin && (
                  <Link href="/admin" onClick={() => setOpen(false)} className="py-2 font-semibold text-rose-600" style={{ fontSize: navFontSize }}>
                    {adminText}
                  </Link>
                )}
              </>
            )}
            <InstallAppMenuItem onClose={() => setOpen(false)} />
            <div className="mt-2 flex justify-center border-t border-slate-200 pt-3 dark:border-zinc-700">
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t('menu_collapse')}
                className="inline-flex items-center justify-center gap-1.5 rounded-full px-5 py-2 text-sm font-medium"
                style={{
                  backgroundColor: 'var(--theme-body-bg)',
                  color: 'var(--theme-header-text)',
                  boxShadow: 'inset 0 0 0 1px var(--theme-surface-border)',
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 14l6-6 6 6" />
                </svg>
                {t('menu_collapse')}
              </button>
            </div>
          </div>
        </div>
      )}

      {designMode ? (
        <div
          className="absolute bottom-0 left-1/2 z-30 flex h-3 w-12 -translate-x-1/2 cursor-ns-resize items-center justify-center rounded-t-md bg-blue-600/80"
          title="ჰედერის სიმაღლე"
          onPointerDown={onHeightPointerDown}
          onPointerMove={onHeightPointerMove}
          onPointerUp={onHeightPointerUp}
          onPointerCancel={onHeightPointerUp}
        />
      ) : null}
    </header>
  );
}
