'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { propertyHref } from '@/lib/propertyPublicPath';
import CompareButton from '@/components/CompareButton';
import FavoriteButton, { replaceStoredFavorites } from '@/components/FavoriteButton';
import PinnedListingMark from '@/components/PinnedListingMark';
import { ApiHttpError, getProperty } from '@/lib/api';
import { apiLang } from '@/lib/apiLang';
import { PropertyThumbImage } from '@/components/PropertyThumbImage';
import type { Property } from '@/lib/types';

// localStorage-ში ფავორიტების წაკითხვა
const FAVORITES_KEY = 'vrgeorgia_favorites';
function getLocalFavorites(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const stored = localStorage.getItem(FAVORITES_KEY);
    return stored ? JSON.parse(stored) : [];
  } catch {
    return [];
  }
}

export default function FavoritesPage() {
  const { t, i18n } = useTranslation();
  const lang = apiLang(i18n.language);
  const [favorites, setFavorites] = useState<Property[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => setHydrated(true), []);

  useEffect(() => {
    if (!hydrated) return;

    const favoriteIds = getLocalFavorites();
    if (favoriteIds.length === 0) {
      setFavorites([]);
      setLoadFailed(false);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);

    // თითოეული ფავორიტის ჩატვირთვა საიტის მიმდინარე ენაზე
    Promise.all(
      favoriteIds.map(async (id) => {
        try {
          const res = await getProperty(id, lang);
          return { id, property: res.property, missing: false, failed: false };
        } catch (err) {
          const missing = err instanceof ApiHttpError && (err.status === 404 || err.status === 400);
          return { id, property: null, missing, failed: !missing };
        }
      })
    ).then((rows) => {
      if (cancelled) return;
      const gone = rows.filter((row) => row.missing).map((row) => row.id);
      if (gone.length > 0) {
        replaceStoredFavorites(favoriteIds.filter((id) => !gone.includes(id)));
      }
      setFavorites(rows.flatMap((row) => (row.property ? [row.property] : [])));
      setLoadFailed(rows.some((row) => row.failed) && rows.every((row) => !row.property));
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [hydrated, lang]);

  // ფავორიტის წაშლისას განახლება
  const handleRemove = (propertyId: string) => {
    setFavorites(favorites.filter(f => f._id !== propertyId));
  };

  if (!hydrated) {
    return <div className="text-sm text-slate-500">Loading...</div>;
  }

  if (loading) {
    return <div className="text-sm text-slate-500">{t('loading')}</div>;
  }

  return (
    <div className="max-w-4xl mx-auto">
      <div className="rounded-lg border border-slate-200 bg-white p-4 mb-4">
        <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
          <svg className="w-6 h-6 text-red-500" fill="currentColor" viewBox="0 0 24 24">
            <path d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" />
          </svg>
          {t('favorites')} ({favorites.length})
        </h1>
      </div>

      {loadFailed ? (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-slate-600">
          {t('error_load_failed')}
        </div>
      ) : favorites.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center">
          <div className="text-6xl mb-4">💔</div>
          <div className="text-slate-600 mb-4">{t('noFavorites')}</div>
          <Link 
            href="/" 
            className="inline-block px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700"
          >
            {t('browseProperties')}
          </Link>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {favorites.map((property) => {
            const mainPhotoIndex = property.mainPhoto || 0;
            const photo = property.photos?.[mainPhotoIndex] || property.photos?.[0];
            
            return (
              <div 
                key={property._id} 
                className="rounded-lg border border-slate-200 bg-white overflow-hidden hover:shadow-lg transition-shadow"
              >
                <Link href={propertyHref(property)}>
                  <div className="aspect-[4/3] relative">
                    {photo ? (
                      <PropertyThumbImage
                        photo={photo}
                        panoramaPhotos={property.panoramaPhotos}
                        alt={property.title}
                        className="w-full h-full object-cover"
                        withSrcSet
                      />
                    ) : (
                      <div className="w-full h-full bg-slate-100 flex items-center justify-center">
                        <span className="text-4xl">🏠</span>
                      </div>
                    )}
                    <div
                      className="absolute right-2 top-2 flex flex-row gap-1.5"
                      onClick={(e) => e.preventDefault()}
                    >
                      <PinnedListingMark pinned={property.pinned} size="sm" />
                      <CompareButton propertyId={property._id} size="sm" />
                      <FavoriteButton propertyId={property._id} size="sm" />
                    </div>
                  </div>
                  <div className="p-3">
                    <div className="font-semibold text-slate-900 truncate">{property.title}</div>
                    <div className="text-sm text-slate-500">{property.city}</div>
                    <div className="text-lg font-bold text-blue-700 mt-1">
                      ${property.price.toLocaleString()}
                    </div>
                    <div className="flex gap-3 text-xs text-slate-500 mt-2">
                      {property.sqm && <span>{property.sqm} {t('sqm_unit_short')}</span>}
                      {property.rooms && <span>{property.rooms} {t('rooms_short')}</span>}
                    </div>
                  </div>
                </Link>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
