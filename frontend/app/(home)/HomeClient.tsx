'use client';

import React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslation } from 'react-i18next';

import { listProperties } from '@/lib/api';
import { apiLang } from '@/lib/apiLang';
import { browserHrefMatches, buildFilteredHref, buildMapHref, filtersToPropertyQuery, listingFiltersToSearchString, readListingSearch } from '@/lib/mapQuery';
import type { Property } from '@/lib/types';
import { Filters, type FiltersState } from '@/components/Filters';
import {
  clearHomeFiltersStorage,
  HOME_FILTERS_INITIAL,
  consumeHomeSearchOnMount,
  markHomeFiltersDocumentUnloading,
  markHomeFiltersForRestore,
  saveHomeSearchSnapshot,
} from '@/lib/homeFiltersStorage';
import { MapView } from '@/components/MapView';
import { PropertyCard } from '@/components/PropertyCard';
import { PropertyCardGridSkeleton } from '@/components/Skeleton';
import { trackSearchFilters } from '@/lib/searchAnalytics';
import { HomeHero } from '@/components/HomeHero';
import { HomeQuickRail, HomeServiceRail } from '@/components/HomeBrowseRails';
import { HomeDealBar } from '@/components/HomeDealBar';
import { HomeTypePanel, HomeLandStatusPanel } from '@/components/HomeTypePanel';
import { Designable } from '@/components/home-design/Designable';
import { useHomeDesignOptional } from '@/components/home-design/HomeDesignContext';
import { useTheme } from '@/components/ThemeProvider';
import {
  DEFAULT_MAP,
  DEFAULT_TYPE_PANEL_ITEMS,
  hexToRgba,
  isRailSectionHiddenForMode,
  resolveMapForMode,
  resolveTypePanelItemsForMode,
  typePanelNeedsCountQuery,
} from '@/lib/homeDesignLayout';
import {
  scaleDesignPx,
  useHomeDesignScale,
} from '@/lib/useIsDesignDesktop';
import { useLocalizeHref } from '@/lib/useSitePathname';

export type HomeInitialListings = {
  properties: Property[];
  total: number;
  totalPages: number;
  typeCounts?: Record<string, number>;
  /** Language the server fetched the listings in. */
  lang: string;
  /** Filters the server already applied, so the first paint matches the URL. */
  filters?: FiltersState;
  sort?: string;
  page?: number;
};

type HomeClientProps = {
  /** Server-rendered first page (default filters, newest first) — real links in the initial HTML. */
  initialListings?: HomeInitialListings | null;
};

const EMOJI_PREFIX_RE = /^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u;
/** Sort options: drop decorative emoji so screen readers announce only the label. */
function plainLabel(value: string): string {
  return value.replace(EMOJI_PREFIX_RE, '').trim() || value;
}

export default function HomeClient({ initialListings = null }: HomeClientProps) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const localizeHref = useLocalizeHref();
  const homeDesign = useHomeDesignOptional();
  const { activeModeId } = useTheme();
  const designMode = homeDesign?.designMode ?? false;
  const modeId = activeModeId || 'day';
  const serviceItemW = homeDesign?.layout.serviceRail.itemW ?? 200;
  const mapLayout = resolveMapForMode(
    homeDesign?.layout.map ?? DEFAULT_MAP,
    modeId
  );
  const mapW = mapLayout.w ?? 1280;
  const mapH = mapLayout.h ?? 360;
  const mapPanelBg = mapLayout.panelBg ?? DEFAULT_MAP.panelBg!;
  const mapPanelBorder = mapLayout.panelBorderColor ?? DEFAULT_MAP.panelBorderColor!;
  const mapPanelRadius = mapLayout.panelBorderRadius ?? DEFAULT_MAP.panelBorderRadius!;
  const mapHeaderText = mapLayout.headerTextColor ?? DEFAULT_MAP.headerTextColor!;
  const mapBeamEnabled = mapLayout.beamEnabled !== false;
  const mapBeamWidthPct = mapLayout.beamWidthPct ?? DEFAULT_MAP.beamWidthPct!;
  const mapBeamHeightPct = mapLayout.beamHeightPct ?? DEFAULT_MAP.beamHeightPct!;
  const mapBeamSkew = mapLayout.beamSkewDeg ?? DEFAULT_MAP.beamSkewDeg!;
  const mapBeamDur = mapLayout.beamDurationSec ?? DEFAULT_MAP.beamDurationSec!;
  const mapBeamCenter = mapLayout.beamColorCenter ?? DEFAULT_MAP.beamColorCenter!;
  const mapBeamSide = mapLayout.beamColorSide ?? DEFAULT_MAP.beamColorSide!;
  const mapBeamOpacity = mapLayout.beamOpacity ?? DEFAULT_MAP.beamOpacity!;
  /** blur ძვირია — 8px-ზე მეტს არ ვხატავთ ანიმაციაზე */
  const mapBeamBlur = Math.min(mapLayout.beamBlurPx ?? DEFAULT_MAP.beamBlurPx!, 8);
  const mapPanelRef = React.useRef<HTMLDivElement | null>(null);
  const [mapBeamInView, setMapBeamInView] = React.useState(true);
  const [mapPageVisible, setMapPageVisible] = React.useState(true);

  React.useEffect(() => {
    if (!mapBeamEnabled) return;
    const onVis = () => setMapPageVisible(document.visibilityState === 'visible');
    onVis();
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [mapBeamEnabled]);

  React.useEffect(() => {
    if (!mapBeamEnabled) return;
    const el = mapPanelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      ([entry]) => setMapBeamInView(Boolean(entry?.isIntersecting)),
      { root: null, threshold: 0.05, rootMargin: '40px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [mapBeamEnabled]);

  const mapBeamPaused = !mapBeamInView || !mapPageVisible;
  const mapBeamStyle = React.useMemo(() => {
    const side = mapBeamSide;
    const center = mapBeamCenter;
    return {
      width: `${mapBeamWidthPct}%`,
      height: `${mapBeamHeightPct}%`,
      top: `calc((100% - ${mapBeamHeightPct}%) / 2)`,
      opacity: mapBeamOpacity,
      filter: mapBeamBlur > 0 ? `blur(${mapBeamBlur}px)` : undefined,
      animationDuration: `${mapBeamDur}s`,
      ['--home-map-beam-skew' as string]: `${mapBeamSkew}deg`,
      background: `linear-gradient(105deg, transparent 0%, ${hexToRgba(side, 0)} 30%, ${hexToRgba(side, 0.2)} 44%, ${hexToRgba(center, 0.9)} 50%, ${hexToRgba(side, 0.28)} 56%, ${hexToRgba(side, 0)} 70%, transparent 100%)`,
    } as React.CSSProperties;
  }, [
    mapBeamWidthPct,
    mapBeamHeightPct,
    mapBeamOpacity,
    mapBeamBlur,
    mapBeamDur,
    mapBeamSkew,
    mapBeamSide,
    mapBeamCenter,
  ]);
  const listingsW = homeDesign?.layout.listings?.w ?? 1280;
  const listingsMinH = homeDesign?.layout.listings?.h ?? 480;
  const typePanelW = homeDesign?.layout.typePanel.w ?? 1280;
  const typePanelPad = homeDesign?.layout.typePanel.pad ?? 10;
  const typePanelGap = homeDesign?.layout.typePanel.gap ?? 12;
  const quickW = homeDesign?.layout.quickRail.w ?? 200;
  const centerW = Math.max(mapW, typePanelW, listingsW);
  const designScale = useHomeDesignScale(centerW);
  /** Fixed space between sort toolbar and property cards. */
  const sortToCardsGapMdPx = 3;
  const sortToCardsGapMobilePx = 3;
  const mapHScaled = scaleDesignPx(mapH, designScale, 180);
  const serviceSectionHidden = isRailSectionHiddenForMode(
    homeDesign?.layout.serviceRail,
    modeId
  );
  const quickSectionHidden = isRailSectionHiddenForMode(
    homeDesign?.layout.quickRail,
    modeId
  );
  // WYSIWYG: Design Mode must use the same visibility as the public page for the active mode
  const showServiceCol = !serviceSectionHidden;
  const showQuickCol = !quickSectionHidden;
  const sideCol = Math.max(
    showServiceCol ? serviceItemW : 0,
    showQuickCol ? quickW : 0
  );
  const ssrListings = initialListings?.properties ?? [];
  const seedFilters = initialListings?.filters ?? HOME_FILTERS_INITIAL;
  const seedSort = initialListings?.sort ?? 'date_desc';
  const seedPage = initialListings?.page ?? 1;
  const [mounted, setMounted] = React.useState(false);
  const [filters, setFilters] = React.useState<FiltersState>(seedFilters);
  const [filtersHydrated, setFiltersHydrated] = React.useState(false);
  const [properties, setProperties] = React.useState<Property[]>(ssrListings);
  const [listedKey, setListedKey] = React.useState(() =>
    listingFiltersToSearchString(seedFilters, seedSort, seedPage)
  );
  const [mapProperties, setMapProperties] = React.useState<Property[]>([]);
  const [totalCount, setTotalCount] = React.useState(initialListings?.total ?? 0);
  const [totalPages, setTotalPages] = React.useState(
    initialListings ? Math.max(1, Math.ceil((initialListings.total || 0) / 40)) : 1
  );
  const [categoryCounts, setCategoryCounts] = React.useState<Record<string, number>>(
    initialListings?.typeCounts ?? {}
  );
  const [loading, setLoading] = React.useState(ssrListings.length === 0);
  const [hasLoadedOnce, setHasLoadedOnce] = React.useState(ssrListings.length > 0);
  const [error, setError] = React.useState<string | null>(null);
  const [currentPage, setCurrentPage] = React.useState(seedPage);
  const [sortBy, setSortBy] = React.useState(seedSort);
  const [mapOpen, setMapOpen] = React.useState(false);
  const [selectedMapPropertyId, setSelectedMapPropertyId] = React.useState<string | null>(null);
  const ITEMS_PER_PAGE = 40;
  const MAP_FETCH_LIMIT = 5000;
  const loadedMapQueryRef = React.useRef<string | null>(null);
  const prevMapOpenRef = React.useRef(false);

  const homeMapProps = {
    properties: mapProperties,
    richHoverTooltips: true as const,
    selectedPropertyId: selectedMapPropertyId,
    onPropertyMarkerClick: setSelectedMapPropertyId,
  };

  React.useEffect(() => {
    setMounted(true);
    const fromUrl = readListingSearch(new URLSearchParams(window.location.search));
    if (listingFiltersToSearchString(fromUrl.filters, fromUrl.sort, fromUrl.page)) {
      setFilters(fromUrl.filters);
      setSortBy(fromUrl.sort);
      setCurrentPage(fromUrl.page);
    } else {
      const saved = consumeHomeSearchOnMount();
      if (saved) {
        setFilters(saved.filters);
        setSortBy(saved.sort);
        setCurrentPage(saved.page);
      } else {
        setFilters({ ...HOME_FILTERS_INITIAL });
        setSortBy('date_desc');
        setCurrentPage(1);
      }
    }
    setFiltersHydrated(true);
  }, []);

  // SPA-ით გასვლა (ობიექტი და სხვა) → უკან დაბრუნებისას აღდგეს;
  // რეფრეშზე beforeunload მონიშნავს unloading-ს და restore არ დაისმება.
  React.useEffect(() => {
    const onBeforeUnload = () => {
      markHomeFiltersDocumentUnloading();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      markHomeFiltersForRestore();
    };
  }, []);

  React.useEffect(() => {
    if (!filtersHydrated) return;
    saveHomeSearchSnapshot({ filters, sort: sortBy, page: currentPage });
  }, [filters, sortBy, currentPage, filtersHydrated]);

  const clearAllFilters = React.useCallback(() => {
    clearHomeFiltersStorage();
    setCurrentPage(1);
    setSortBy('date_desc');
    setFilters({ ...HOME_FILTERS_INITIAL });
  }, []);

  const handleFiltersChange = React.useCallback((next: FiltersState) => {
    setCurrentPage(1);
    setFilters(next);
  }, []);

  const patchFilters = React.useCallback((updater: (prev: FiltersState) => FiltersState) => {
    setCurrentPage(1);
    setFilters(updater);
  }, []);

  const handleSortChange = React.useCallback((next: string) => {
    setCurrentPage(1);
    setSortBy(next);
  }, []);

  const tr = React.useCallback(
    (key: string, fallback: string) => {
      const value = t(key);
      return !value || value === key ? fallback : value;
    },
    [t]
  );

  React.useEffect(() => {
    if (!filtersHydrated) return;
    const href = localizeHref(buildFilteredHref('/', filters, sortBy, currentPage));
    if (browserHrefMatches(href)) return;
    router.replace(href, { scroll: false });
  }, [filters, sortBy, currentPage, filtersHydrated, localizeHref, router]);

  const needTypeCounts = React.useMemo(() => {
    const fromLayout = homeDesign?.layout.typePanel.items;
    const base = fromLayout?.length ? fromLayout : DEFAULT_TYPE_PANEL_ITEMS;
    return typePanelNeedsCountQuery(
      resolveTypePanelItemsForMode(base, activeModeId || 'day')
    );
  }, [homeDesign?.layout.typePanel.items, activeModeId]);

  React.useEffect(() => {
    if (!filtersHydrated) return;
    if (!needTypeCounts) {
      setCategoryCounts({});
      return;
    }
    listProperties({
      lang: apiLang(i18n.language),
      page: 1,
      limit: 1,
      includeTypeCounts: true,
    })
      .then((r) => setCategoryCounts(r.typeCounts || {}))
      .catch(() => {});
  }, [filtersHydrated, i18n.language, needTypeCounts]);

  React.useEffect(() => {
    if (!filtersHydrated) return;

    let alive = true;
    const requestKey = listingFiltersToSearchString(filters, sortBy, currentPage);
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);

      const baseQuery = filtersToPropertyQuery(filters, sortBy, i18n.language);

      listProperties({
        ...baseQuery,
        page: currentPage,
        limit: ITEMS_PER_PAGE,
      })
        .then((listRes) => {
          if (!alive) return;
          setProperties(listRes.properties);
          setListedKey(requestKey);
          setTotalCount(listRes.total ?? listRes.properties.length);
          setTotalPages(listRes.totalPages ?? 1);
          trackSearchFilters('home', filters, {
            sort: sortBy,
            resultCount: listRes.total ?? listRes.properties.length,
          });
        })
        .catch((e) => {
          if (!alive) return;
          setError(e.message || 'Failed');
        })
        .finally(() => {
          if (!alive) return;
          setLoading(false);
          setHasLoadedOnce(true);
        });
    }, 400);

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [filters, sortBy, i18n.language, filtersHydrated, currentPage]);

  const mapQueryKey = `${sortBy}|${i18n.language}|${JSON.stringify(filters)}`;

  React.useEffect(() => {
    if (!filtersHydrated || !mapOpen) {
      prevMapOpenRef.current = mapOpen;
      return;
    }
    if (loadedMapQueryRef.current === mapQueryKey) {
      prevMapOpenRef.current = true;
      return;
    }
    setMapProperties([]);

    const justOpened = !prevMapOpenRef.current;
    prevMapOpenRef.current = true;

    let alive = true;
    const timer = window.setTimeout(() => {
      listProperties({
        ...filtersToPropertyQuery(filters, sortBy, i18n.language),
        page: 1,
        limit: MAP_FETCH_LIMIT,
        view: 'map',
      })
        .then((mapRes) => {
          if (!alive) return;
          setMapProperties(mapRes.properties);
          setSelectedMapPropertyId(null);
          loadedMapQueryRef.current = mapQueryKey;
        })
        .catch(() => {
          if (!alive) return;
          setMapProperties([]);
        });
    }, justOpened ? 0 : 400);

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [filters, sortBy, i18n.language, filtersHydrated, mapOpen, mapQueryKey]);

  const handlePageChange = (page: number) => {
    setCurrentPage(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const searchQuery = filters.q.trim();
  const viewKey = listingFiltersToSearchString(filters, sortBy, currentPage);
  // A previous page (including pinned cards) stays visible only while it is the
  // list for the filters now on screen. A new filter hides non-matching pins immediately.
  const listMatchesView = viewKey === listedKey;
  const showSkeleton = !listMatchesView || (properties.length === 0 && (loading || !filtersHydrated));
  const showEmptyResults =
    listMatchesView && filtersHydrated && hasLoadedOnce && !loading && !error && totalCount === 0;
  const mapHref = localizeHref(buildMapHref(filters, sortBy));

  return (
    <div className="text-slate-900">
      <HomeHero
        title={tr('home_hero_title', 'შენი სახლი საქართველოში')}
        subtitle={tr(
          'home_hero_subtitle',
          'იპოვე ბინა, სახლი ან კომერციული ფართი — მარტივი ძიებით და რუკით.'
        )}
        dealBar={
          <HomeDealBar
            filters={filters}
            onChange={handleFiltersChange}
            designMode={designMode}
          />
        }
      >
        <Filters
          value={filters}
          onChange={handleFiltersChange}
          variant="heroCompact"
          categoryCounts={categoryCounts}
          designMode={designMode}
        />
      </HomeHero>

      {/* ქვედა ბლოკი — იგივე ცენტრის სიგანე რაც ჰეროს სერჩს; rail-ები გვერდით, ცენტრს არ ავიწროებენ */}
      <div
        className="relative mx-auto w-full max-w-full px-3 pb-3 sm:px-0 sm:py-4 max-md:pt-[var(--mobile-stack)] md:max-w-[var(--home-max)]"
        style={
          {
            '--mobile-stack': `${homeDesign?.layout.hero.mobileStackGap ?? 4}px`,
            '--home-max':
              sideCol > 0
                ? `calc(${centerW}px + ${sideCol * 2}px + 2.5rem)`
                : `${centerW}px`,
          } as React.CSSProperties
        }
      >
        {showServiceCol ? (
          <aside
            className="absolute left-0 top-0 z-[1] hidden w-[var(--home-side-col)] justify-end xl:flex"
            style={
              {
                '--home-side-col': `${sideCol || serviceItemW}px`,
                width: sideCol || serviceItemW,
              } as React.CSSProperties
            }
          >
            <div className="sticky top-28">
              <Designable id="serviceRail">
                <HomeServiceRail />
              </Designable>
            </div>
          </aside>
        ) : null}

        <div
          data-design-center
          className="relative z-0 mx-auto min-w-0 w-full max-w-full md:max-w-[var(--center-w)] max-md:pb-[var(--design-inspector-pad,0px)]"
          style={{ '--center-w': `${centerW}px` } as React.CSSProperties}
        >
            <div className="flex w-full flex-col max-md:[gap:var(--mobile-stack)] md:gap-4">
              <Designable id="typePanel" className="max-md:hidden">
                <div
                  className="mx-auto h-auto w-full max-w-full md:max-w-[var(--type-w)]"
                  style={
                    {
                      width: '100%',
                      '--type-w': `${typePanelW}px`,
                    } as React.CSSProperties
                  }
                >
                  <HomeTypePanel
                    hideMobile
                    filters={filters}
                    onPatch={patchFilters}
                    categoryCounts={categoryCounts}
                    tr={tr}
                    designMode={designMode}
                    pad={typePanelPad}
                    gap={typePanelGap}
                    designScale={1}
                  />
                </div>
              </Designable>

              <HomeLandStatusPanel
                filters={filters}
                onPatch={patchFilters}
                tr={tr}
              />

              <Designable id="map">
                <div
                  ref={mapPanelRef}
                  className="home-map-panel mx-auto w-full max-w-full overflow-hidden border md:max-w-[var(--map-w)]"
                  style={
                    {
                      width: '100%',
                      '--map-w': `${mapW}px`,
                      backgroundColor: mapPanelBg,
                      borderColor: mapPanelBorder,
                      borderRadius: mapPanelRadius,
                    } as React.CSSProperties
                  }
                >
                  <div className="home-map-panel__header relative z-[1] flex min-h-11 items-center gap-2 px-3 py-2">
                    {mapBeamEnabled ? (
                      <span
                        className={`home-map-panel__beam${mapBeamPaused ? ' is-paused' : ''}`}
                        aria-hidden
                        style={mapBeamStyle}
                      />
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setMapOpen((open) => !open)}
                      onPointerDown={(e) => e.stopPropagation()}
                      className="pointer-events-auto relative z-[2] flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 text-left"
                      style={{ color: mapHeaderText }}
                      aria-expanded={mapOpen}
                      aria-label={
                        mapOpen
                          ? tr('map_collapse', 'რუკის ჩაკეცვა')
                          : tr('map_expand', 'რუკის ჩამოშლა')
                      }
                    >
                      <span className="min-w-0 flex-1 text-sm font-semibold">
                        {tr('map', 'რუკა')}
                      </span>
                      <svg
                        className={`h-5 w-5 shrink-0 text-slate-400 transition-transform ${mapOpen ? 'rotate-180' : ''}`}
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        aria-hidden
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                    </button>
                    <Link
                      href={mapHref}
                      className="pointer-events-auto relative z-[2] shrink-0 whitespace-nowrap rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 dark:bg-amber-500 dark:text-black dark:hover:bg-amber-400 md:px-3 md:py-2 md:text-sm"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      {tr('map_open_full_view', 'რუკაზე ძებნა')}
                    </Link>
                  </div>
                  <div
                    className={`overflow-hidden transition-[height] duration-300 ease-out ${
                      mapOpen
                        ? 'h-[360px] border-t border-slate-100 dark:border-zinc-700 md:h-[var(--map-h)]'
                        : 'h-0'
                    }`}
                    style={
                      {
                        '--map-h': `${Math.max(160, mapHScaled)}px`,
                      } as React.CSSProperties
                    }
                  >
                    {mapOpen ? (
                      <div
                        className="pointer-events-auto relative h-full"
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        <Link
                          href={mapHref}
                          aria-label={tr('map_open_full_view', 'რუკაზე ძებნა')}
                          title={tr('map_open_full_view', 'რუკაზე ძებნა')}
                          className="absolute bottom-3 right-3 z-[1000] flex h-10 w-10 items-center justify-center rounded-lg bg-black/55 text-white shadow-lg backdrop-blur-sm transition-colors hover:bg-black/80"
                        >
                          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5v-4m0 4h-4m4 0l-5-5" />
                          </svg>
                        </Link>
                        <MapView
                          key={`home-map-${mapW}x${Math.max(160, mapH)}`}
                          {...homeMapProps}
                          heightClassName="h-full"
                          className="h-full w-full"
                        />
                      </div>
                    ) : null}
                  </div>
                </div>
              </Designable>

              <div className="space-y-3 xl:hidden sm:mt-4">
                {!serviceSectionHidden ? (
                  <div className="flex justify-center overflow-x-auto pb-1">
                    <HomeServiceRail />
                  </div>
                ) : null}
                {!quickSectionHidden ? (
                  <div className="overflow-x-auto pb-1">
                    <HomeQuickRail />
                  </div>
                ) : null}
              </div>

              <Designable id="listings">
                <div
                  className="flex w-full flex-col max-w-full md:max-w-[var(--listings-w)] md:min-h-[var(--listings-min-h)]"
                  style={
                    {
                      width: '100%',
                      '--listings-w': `${listingsW}px`,
                      '--listings-min-h': `${scaleDesignPx(listingsMinH, designScale, 240)}px`,
                      '--sort-cards-gap-md': `${sortToCardsGapMdPx}px`,
                      '--sort-cards-gap-mobile': `${sortToCardsGapMobilePx}px`,
                    } as React.CSSProperties
                  }
                >
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/50 dark:text-red-200">
              {error}
            </div>
          )}

          {showSkeleton && <PropertyCardGridSkeleton count={8} compactPhoto />}

          {showEmptyResults ? (
            <div className="rounded-xl border border-slate-200 bg-white px-6 py-14 text-center dark:border-zinc-700 dark:bg-zinc-900">
              <h2 className="text-lg font-semibold text-slate-800 dark:text-zinc-100">
                {tr('search_no_results_title', 'ობიექტი ვერ მოიძებნა')}
              </h2>
              <p className="mx-auto mt-3 max-w-lg text-sm leading-relaxed text-slate-600 dark:text-zinc-400">
                {searchQuery
                  ? mounted
                    ? t('search_no_results_query', { query: searchQuery })
                    : `საძიებო სიტყვით «${searchQuery}» შესაბამისი განცხადება ვერ მოიძებნა.`
                  : tr('search_no_results_filters', 'თქვენი არჩეული ფილტრებით განცხადება ვერ მოიძებნა.')}
              </p>
              <button
                type="button"
                onClick={clearAllFilters}
                className="mt-6 inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
              >
                {tr('clear_filters', 'გასუფთავება')}
              </button>
            </div>
          ) : null}

          {!showSkeleton && totalCount > 0 && (
            <div className="flex items-center gap-2">
              <div
                className="flex min-w-0 flex-1 items-center gap-1 text-sm text-slate-600 dark:text-zinc-300"
                title={`${tr('found', 'ნაპოვნია')} ${totalCount} ${tr('objects', 'ობიექტი')}${
                  totalPages > 1 ? ` · ${tr('page_of', 'გვერდი')} ${currentPage} / ${totalPages}` : ''
                }`}
              >
                <span className="sm:hidden" aria-hidden>
                  🏠
                </span>
                <span className="hidden sm:inline">
                  {tr('found', 'ნაპოვნია')}:{' '}
                </span>
                <span className="font-semibold tabular-nums text-slate-900 dark:text-amber-400">
                  {totalCount}
                </span>
                <span className="min-w-0 truncate"> {tr('objects', 'ობიექტი')}</span>
                {totalPages > 1 ? (
                  <span className="shrink-0 tabular-nums text-slate-500 dark:text-zinc-400">
                    <span className="sm:hidden">
                      {' '}
                      · {tr('page_short', 'გვ.')} {currentPage}/{totalPages}
                    </span>
                    <span className="hidden sm:inline">
                      {' '}
                      ({tr('page_of', 'გვერდი')} {currentPage} / {totalPages})
                    </span>
                  </span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="hidden shrink-0 text-xs text-slate-500 sm:inline dark:text-zinc-500">
                  {tr('sorting', 'სორტირება')}:
                </span>
                <select
                  aria-label={tr('sorting', 'სორტირება')}
                  className="w-auto max-w-[11.5rem] rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs max-sm:[field-sizing:content] sm:max-w-none sm:px-3 sm:text-sm dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100"
                  value={sortBy}
                  onChange={(e) => handleSortChange(e.target.value)}
                >
                  <option value="date_desc">{plainLabel(tr('sort_date_desc', 'ახალი → ძველი'))}</option>
                  <option value="date_asc">{plainLabel(tr('sort_date_asc', 'ძველი → ახალი'))}</option>
                  <option value="price_asc">{plainLabel(tr('sort_price_asc', 'ფასი ↑'))}</option>
                  <option value="price_desc">{plainLabel(tr('sort_price_desc', 'ფასი ↓'))}</option>
                  <option value="area_asc">{plainLabel(tr('sort_area_asc', 'ფართობი ↑'))}</option>
                  <option value="area_desc">{plainLabel(tr('sort_area_desc', 'ფართობი ↓'))}</option>
                  <option value="views_desc">{plainLabel(tr('sort_views_desc', 'ნახვები ↓'))}</option>
                  <option value="views_asc">{plainLabel(tr('sort_views_asc', 'ნახვები ↑'))}</option>
                </select>
              </div>
            </div>
          )}

          {!showSkeleton && !showEmptyResults && (
            <div className="mt-[var(--sort-cards-gap-mobile)] grid grid-cols-1 gap-4 sm:grid-cols-2 md:mt-[var(--sort-cards-gap-md)] lg:grid-cols-4">
              {properties.map((p, i) => (
                <PropertyCard key={p._id} p={p} compactPhoto priority={i < 4} />
              ))}
            </div>
          )}

          {!showSkeleton && totalPages > 1 && (
            <div className="mt-6 flex items-center justify-center gap-2">
              <button
                onClick={() => handlePageChange(currentPage - 1)}
                disabled={currentPage === 1}
                className="rounded-lg border border-slate-300 px-3 py-2 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-600 dark:bg-zinc-900 dark:hover:bg-zinc-800 dark:text-zinc-200"
              >
                ←
              </button>

              {Array.from({ length: totalPages }, (_, i) => i + 1).map((page) => {
                const showPage = page === 1 || page === totalPages || Math.abs(page - currentPage) <= 2;
                const showEllipsis =
                  (page === 2 && currentPage > 4) ||
                  (page === totalPages - 1 && currentPage < totalPages - 3);

                if (showEllipsis) {
                  return (
                    <span key={page} className="px-2 text-slate-400 dark:text-zinc-600">
                      ...
                    </span>
                  );
                }

                if (!showPage) return null;

                return (
                  <button
                    key={page}
                    onClick={() => handlePageChange(page)}
                    className={`min-w-[40px] rounded-lg border px-3 py-2 transition-colors ${
                      page === currentPage
                        ? 'border-blue-600 bg-blue-600 text-white dark:border-amber-500 dark:bg-amber-500 dark:text-black'
                        : 'border-slate-300 hover:bg-slate-100 dark:border-zinc-600 dark:hover:bg-zinc-800 dark:text-zinc-200'
                    }`}
                  >
                    {page}
                  </button>
                );
              })}

              <button
                onClick={() => handlePageChange(currentPage + 1)}
                disabled={currentPage === totalPages}
                className="rounded-lg border border-slate-300 px-3 py-2 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-600 dark:bg-zinc-900 dark:hover:bg-zinc-800 dark:text-zinc-200"
              >
                →
              </button>
            </div>
          )}
                </div>
              </Designable>
            </div>
        </div>

        {showQuickCol ? (
          <aside
            className="absolute right-0 top-0 z-[1] hidden xl:block"
            style={{ width: sideCol || quickW }}
          >
            <div className="sticky top-28">
              <Designable id="quickRail">
                <HomeQuickRail />
              </Designable>
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  );
}
