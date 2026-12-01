'use client';

import React from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { uploadServicesMediaFile } from '@/lib/api';
import { LightboxZoomImage } from '@/components/LightboxZoomImage';
import {
  detectMediaKindFromUrl,
  needsExternalMediaResolve,
} from '@/lib/designMedia';
import { extractYouTubeVideoId } from '@/lib/youtubeEmbed';
import {
  BeforeAfterSlider,
  CompareSidePreview,
} from '@/components/services/BeforeAfterCompare';
import {
  ServiceCoverMedia,
  normalizeServiceMediaUrl,
  resolveServiceMediaUrl,
} from '@/components/services/ServiceCoverMedia';
import {
  servicesText,
  type ServiceProject,
  type ServiceProjectCompare,
  type ServiceProjectMedia,
  type ServicesLang,
} from '@/lib/servicesContent';

const MAX_PROJECTS = 40;
const MAX_MEDIA = 30;
const MAX_COMPARES = 10;
const IMAGE_LIMIT = 10 * 1024 * 1024;
const VIDEO_LIMIT = 300 * 1024 * 1024;

function newId(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** რედაქტორში მითითებული მედია ლინკის ჩვენება + კოპირება / გახსნა */
export function MediaSourceUrl({ url, className }: { url: string; className?: string }) {
  const [copied, setCopied] = React.useState(false);
  const value = String(url || '').trim();
  if (!value) return null;

  return (
    <div
      className={`flex min-w-0 items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-1 dark:border-zinc-600 dark:bg-zinc-900/70 ${className || ''}`}
    >
      <a
        href={value}
        target="_blank"
        rel="noreferrer"
        title={value}
        className="min-w-0 flex-1 truncate text-[10px] text-blue-700 underline-offset-2 hover:underline dark:text-blue-300"
        onClick={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {value}
      </a>
      <button
        type="button"
        title="კოპირება"
        onClick={(event) => {
          event.stopPropagation();
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          });
        }}
        onMouseDown={(event) => event.stopPropagation()}
        className="shrink-0 rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 ring-1 ring-slate-200 dark:bg-zinc-800 dark:text-zinc-100 dark:ring-zinc-600"
      >
        {copied ? '✓' : 'კოპი'}
      </button>
    </div>
  );
}

function emptyProject(): ServiceProject {
  return {
    id: newId('project'),
    title: { ka: '', en: '', ru: '' },
    body: { ka: '', en: '', ru: '' },
    media: [],
    compares: [],
  };
}

function emptyCompare(): ServiceProjectCompare {
  return {
    id: newId('compare'),
    before: { kind: 'image', url: '' },
    after: { kind: 'image', url: '' },
    labelBefore: { ka: '', en: '', ru: '' },
    labelAfter: { ka: '', en: '', ru: '' },
  };
}

function visibleProjects(projects: ServiceProject[], lang: ServicesLang) {
  return projects.filter((project) => {
    const title = servicesText(lang, project.title);
    const body = servicesText(lang, project.body);
    const compares = project.compares || [];
    return Boolean(title || body || project.media.length || compares.length);
  });
}

export function hasVisibleProjects(projects: ServiceProject[], lang: ServicesLang) {
  return visibleProjects(projects, lang).length > 0;
}

function photoGridClass(count: number) {
  if (count <= 1) return 'grid-cols-1';
  if (count === 2) return 'grid-cols-1 sm:grid-cols-2';
  return 'grid-cols-2 lg:grid-cols-3';
}

function ProjectLightbox({
  items,
  index,
  title,
  onClose,
  onIndex,
}: {
  items: ServiceProjectMedia[];
  index: number;
  title: string;
  onClose: () => void;
  onIndex: (index: number) => void;
}) {
  const { t } = useTranslation();
  const [ready, setReady] = React.useState(false);
  const count = items.length;
  const safeIndex = ((index % count) + count) % count;
  const current = items[safeIndex];

  const goPrev = React.useCallback(() => {
    if (count <= 1) return;
    onIndex((safeIndex - 1 + count) % count);
  }, [count, onIndex, safeIndex]);

  const goNext = React.useCallback(() => {
    if (count <= 1) return;
    onIndex((safeIndex + 1) % count);
  }, [count, onIndex, safeIndex]);

  React.useEffect(() => {
    setReady(true);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.body.dataset.lightboxOpen = '1';
    return () => {
      document.body.style.overflow = prev;
      delete document.body.dataset.lightboxOpen;
    };
  }, []);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        if (event.key === 'ArrowLeft') goPrev();
        else goNext();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [goNext, goPrev, onClose]);

  const videoRef = React.useRef<HTMLVideoElement>(null);
  const [displayUrl, setDisplayUrl] = React.useState(current?.url || '');

  React.useEffect(() => {
    let cancelled = false;
    const raw = (current?.url || '').trim();
    setDisplayUrl(raw);
    if (!raw || !needsExternalMediaResolve(raw)) return;
    void resolveServiceMediaUrl(raw).then((resolved) => {
      if (!cancelled && resolved) setDisplayUrl(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [current?.url]);

  const mediaUrl = displayUrl || current?.url || '';
  const ytId = current?.kind === 'video' ? extractYouTubeVideoId(mediaUrl) : null;
  /** Lightbox: native YouTube controls (seek bar) — not the muted design-mode embed. */
  const ytEmbed =
    current?.kind === 'video' && ytId
      ? `https://www.youtube.com/embed/${ytId}?autoplay=1&controls=1&rel=0&modestbranding=1&playsinline=1&fs=1`
      : null;

  React.useEffect(() => {
    const el = videoRef.current;
    if (!ready || !el || current?.kind !== 'video' || ytId) return;
    const play = el.play();
    if (play) play.catch(() => undefined);
  }, [current, mediaUrl, ready, ytId]);

  if (!ready || !current) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] bg-black/85"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title || t('services_projects', 'პროექტები')}
    >
      <button
        type="button"
        aria-label={t('close', 'დახურვა')}
        className="absolute right-4 top-4 z-[10001] flex h-11 w-11 items-center justify-center rounded-full bg-white text-zinc-900 shadow-lg transition hover:bg-zinc-100"
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
      >
        <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden>
          <path strokeLinecap="round" d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>

      {count > 1 ? (
        <button
          type="button"
          aria-label={t('previous_photo', 'წინა ფოტო')}
          className="absolute left-0 top-16 z-[10000] flex h-[calc(100%-9rem)] w-12 items-center justify-center bg-gradient-to-r from-black/40 to-transparent text-5xl text-white/80 transition hover:from-black/60 hover:text-white md:w-20"
          onClick={(event) => {
            event.stopPropagation();
            goPrev();
          }}
        >
          ‹
        </button>
      ) : null}

      <div className="absolute inset-x-0 top-16 bottom-28 flex items-center justify-center">
        <div
          className="h-full w-[min(96vw,1600px)]"
          onClick={(event) => event.stopPropagation()}
        >
          {current.kind === 'video' ? (
            ytEmbed ? (
              <iframe
                key={mediaUrl}
                src={ytEmbed}
                title={title || 'YouTube'}
                className="h-full w-full bg-black"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
            ) : (
              <video
                ref={videoRef}
                key={mediaUrl}
                src={mediaUrl}
                controls
                autoPlay
                playsInline
                className="h-full w-full bg-black object-contain"
              />
            )
          ) : (
            <LightboxZoomImage
              key={mediaUrl}
              src={mediaUrl}
              alt={title}
              onSwipeLeft={count > 1 ? goNext : undefined}
              onSwipeRight={count > 1 ? goPrev : undefined}
            />
          )}
        </div>
      </div>

      {count > 1 ? (
        <button
          type="button"
          aria-label={t('next_photo', 'შემდეგი ფოტო')}
          className="absolute right-0 top-16 z-[10000] flex h-[calc(100%-9rem)] w-12 items-center justify-center bg-gradient-to-l from-black/40 to-transparent text-5xl text-white/80 transition hover:from-black/60 hover:text-white md:w-20"
          onClick={(event) => {
            event.stopPropagation();
            goNext();
          }}
        >
          ›
        </button>
      ) : null}

      <div
        className="absolute bottom-4 left-1/2 z-[10000] -translate-x-1/2 rounded-full bg-black/70 px-4 py-1.5 text-sm text-white"
        onClick={(event) => event.stopPropagation()}
      >
        {safeIndex + 1} / {count}
      </div>

      {count > 1 ? (
        <div
          className="absolute bottom-14 left-1/2 z-[10000] flex max-w-[80vw] -translate-x-1/2 gap-1.5 overflow-x-auto p-2"
          onClick={(event) => event.stopPropagation()}
        >
          {items.map((item, itemIndex) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onIndex(itemIndex)}
              className={`relative h-12 w-12 shrink-0 overflow-hidden rounded-md border-2 transition ${
                itemIndex === safeIndex ? 'scale-105 border-white' : 'border-transparent opacity-60 hover:opacity-100'
              }`}
            >
              <ServiceCoverMedia
                url={item.url}
                mode="thumb"
                className="h-full w-full object-cover"
              />
              {item.kind === 'video' ? (
                <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-sm text-white">▶</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>,
    document.body
  );
}

export function ServiceProjectsView({
  projects,
  lang,
}: {
  projects: ServiceProject[];
  lang: ServicesLang;
}) {
  const { t } = useTranslation();
  const items = visibleProjects(projects, lang);
  const [open, setOpen] = React.useState<{ projectId: string; index: number } | null>(null);

  if (!items.length) return null;

  const openProject = open ? items.find((project) => project.id === open.projectId) : null;
  const openMedia = openProject?.media || [];
  const openTitle = openProject ? servicesText(lang, openProject.title) : '';

  return (
    <section className="mt-6">
      <h2 className="text-lg font-bold text-slate-900 dark:text-zinc-50">
        {t('services_projects', 'პროექტები')}
      </h2>
      <div className="mt-3 space-y-4">
        {items.map((project) => {
          const title = servicesText(lang, project.title);
          const body = servicesText(lang, project.body);
          const media = project.media;
          const compares = project.compares || [];
          return (
            <article
              key={project.id}
              className="rounded-2xl border border-slate-200/90 bg-slate-50/70 p-3 dark:border-zinc-700 dark:bg-black/20 md:p-4"
            >
              {title ? (
                <h3 className="text-base font-semibold tracking-tight text-slate-900 dark:text-zinc-50 md:text-lg">{title}</h3>
              ) : null}
              {body ? (
                <p className="mt-1.5 max-w-3xl whitespace-pre-wrap text-sm leading-relaxed text-slate-600 dark:text-zinc-300">
                  {body}
                </p>
              ) : null}
              {media.length ? (
                <div className={`mt-3 grid gap-2 ${photoGridClass(media.length)}`}>
                  {media.map((item, mediaIndex) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setOpen({ projectId: project.id, index: mediaIndex })}
                      className="group relative overflow-hidden rounded-xl bg-slate-200 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 dark:bg-zinc-800"
                    >
                      <ServiceCoverMedia
                        url={item.url}
                        mode="thumb"
                        alt={title || ''}
                        className={`w-full object-cover transition duration-300 group-hover:scale-[1.02] ${
                          item.kind === 'video'
                            ? 'aspect-[4/3]'
                            : media.length === 1
                              ? 'aspect-[16/9] max-h-[36rem]'
                              : 'aspect-[4/3]'
                        }`}
                      />
                      {item.kind === 'video' ? (
                        <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25">
                          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/90 text-2xl text-zinc-900 shadow-lg">
                            ▶
                          </span>
                        </span>
                      ) : (
                        <span className="pointer-events-none absolute inset-0 bg-black/0 transition group-hover:bg-black/15" />
                      )}
                    </button>
                  ))}
                </div>
              ) : null}
              {compares.length ? (
                <div className="mt-4 space-y-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-zinc-400">
                    იყო / გახდა
                  </p>
                  <div
                    className={`grid gap-3 ${compares.length === 1 ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-2'}`}
                  >
                    {compares.map((compare) => (
                      <BeforeAfterSlider
                        key={compare.id}
                        compare={compare}
                        lang={lang}
                        withSound
                        className="aspect-[16/10] w-full rounded-xl"
                      />
                    ))}
                  </div>
                </div>
              ) : null}
            </article>
          );
        })}
      </div>

      {open && openMedia.length ? (
        <ProjectLightbox
          items={openMedia}
          index={open.index}
          title={openTitle}
          onClose={() => setOpen(null)}
          onIndex={(index) => setOpen({ projectId: open.projectId, index })}
        />
      ) : null}
    </section>
  );
}

export function ServiceProjectsEditor({
  projects,
  lang,
  onChange,
}: {
  projects: ServiceProject[];
  lang: ServicesLang;
  onChange: (projects: ServiceProject[]) => void;
}) {
  const [busyId, setBusyId] = React.useState('');
  const [error, setError] = React.useState('');
  const [urlDraft, setUrlDraft] = React.useState<Record<string, string>>({});
  /** key = `${compareId}:before` | `${compareId}:after` */
  const [compareUrlDraft, setCompareUrlDraft] = React.useState<Record<string, string>>({});
  const [dragMedia, setDragMedia] = React.useState<{ projectId: string; mediaId: string } | null>(
    null
  );
  const projectsRef = React.useRef(projects);
  projectsRef.current = projects;

  const patch = (id: string, next: Partial<ServiceProject>) => {
    onChange(projectsRef.current.map((project) => (project.id === id ? { ...project, ...next } : project)));
  };

  const moveMedia = (projectId: string, mediaId: string, direction: -1 | 1) => {
    const project = projectsRef.current.find((item) => item.id === projectId);
    if (!project) return;
    const index = project.media.findIndex((item) => item.id === mediaId);
    if (index < 0) return;
    const target = index + direction;
    if (target < 0 || target >= project.media.length) return;
    const next = project.media.slice();
    const [row] = next.splice(index, 1);
    next.splice(target, 0, row);
    patch(projectId, { media: next });
  };

  const reorderMedia = (projectId: string, fromId: string, toId: string) => {
    if (fromId === toId) return;
    const project = projectsRef.current.find((item) => item.id === projectId);
    if (!project) return;
    const from = project.media.findIndex((item) => item.id === fromId);
    const to = project.media.findIndex((item) => item.id === toId);
    if (from < 0 || to < 0) return;
    const next = project.media.slice();
    const [row] = next.splice(from, 1);
    next.splice(to, 0, row);
    patch(projectId, { media: next });
  };

  const patchCompare = (
    projectId: string,
    compareId: string,
    next: Partial<ServiceProjectCompare>
  ) => {
    const project = projectsRef.current.find((item) => item.id === projectId);
    if (!project) return;
    const compares = (project.compares || []).map((row) =>
      row.id === compareId ? { ...row, ...next } : row
    );
    patch(projectId, { compares });
  };

  const setCompareSide = async (
    projectId: string,
    compareId: string,
    side: 'before' | 'after',
    url: string,
    kind?: 'image' | 'video'
  ) => {
    const project = projectsRef.current.find((item) => item.id === projectId);
    const compare = (project?.compares || []).find((row) => row.id === compareId);
    if (!compare) return;
    const detected = kind || (detectMediaKindFromUrl(url) === 'video' ? 'video' : 'image');
    patchCompare(projectId, compareId, {
      [side]: { kind: detected, url },
    });
  };

  const upload = async (projectId: string, list: FileList | null) => {
    const files = Array.from(list || []);
    if (!files.length) return;
    const project = projects.find((item) => item.id === projectId);
    if (!project) return;
    if (project.media.length + files.length > MAX_MEDIA) {
      setError(`ერთ პროექტზე მაქსიმუმ ${MAX_MEDIA} ფაილი`);
      return;
    }
    setBusyId(projectId);
    setError('');
    const added: ServiceProjectMedia[] = [];
    try {
      for (const file of files) {
        const video = file.type.startsWith('video/');
        if (!video && !file.type.startsWith('image/')) {
          setError('დასაშვებია სურათი, GIF ან ვიდეო (MP4, WebM, MOV)');
          continue;
        }
        if (file.size > (video ? VIDEO_LIMIT : IMAGE_LIMIT)) {
          setError(video ? 'ვიდეო ძალიან დიდია (მაქს. 300 MB)' : 'სურათი ძალიან დიდია (მაქს. 10 MB)');
          continue;
        }
        const result = await uploadServicesMediaFile(file);
        if (!result?.url) {
          setError('ფაილის ატვირთვა ვერ მოხერხდა');
          continue;
        }
        added.push({
          id: newId('media'),
          kind: result.kind === 'video' || video ? 'video' : 'image',
          url: result.url,
        });
      }
      if (added.length) {
        const current = projectsRef.current.find((item) => item.id === projectId);
        patch(projectId, { media: [...(current?.media || project.media), ...added] });
      }
    } catch (e: unknown) {
      const message =
        e && typeof e === 'object' && 'message' in e
          ? String((e as { message?: string }).message)
          : 'ფაილის ატვირთვა ვერ მოხერხდა';
      setError(message);
    } finally {
      setBusyId('');
    }
  };

  const addMediaLink = async (projectId: string) => {
    const project = projectsRef.current.find((item) => item.id === projectId);
    if (!project) return;
    const normalized = normalizeServiceMediaUrl(urlDraft[projectId] || '');
    if (!normalized) {
      setError('ჩასვით სწორი ლინკი (https://...)');
      return;
    }
    if (project.media.length >= MAX_MEDIA) {
      setError(`ერთ პროექტზე მაქსიმუმ ${MAX_MEDIA} მედია`);
      return;
    }
    setBusyId(projectId);
    setError('');
    try {
      const url = (await resolveServiceMediaUrl(normalized)) || normalized;
      const detected = detectMediaKindFromUrl(url);
      const kind: ServiceProjectMedia['kind'] = detected === 'video' ? 'video' : 'image';
      const current = projectsRef.current.find((item) => item.id === projectId) || project;
      patch(projectId, {
        media: [...current.media, { id: newId('media'), kind, url }],
      });
      setUrlDraft((prev) => ({ ...prev, [projectId]: '' }));
    } catch (e: unknown) {
      const message =
        e && typeof e === 'object' && 'message' in e
          ? String((e as { message?: string }).message)
          : 'მედია ლინკის გახსნა ვერ მოხერხდა';
      setError(message);
    } finally {
      setBusyId('');
    }
  };

  const uploadCompareSide = async (
    projectId: string,
    compareId: string,
    side: 'before' | 'after',
    list: FileList | null
  ) => {
    const file = list?.[0];
    if (!file) return;
    const video = file.type.startsWith('video/');
    if (!video && !file.type.startsWith('image/')) {
      setError('დასაშვებია სურათი, GIF ან ვიდეო');
      return;
    }
    if (file.size > (video ? VIDEO_LIMIT : IMAGE_LIMIT)) {
      setError(video ? 'ვიდეო ძალიან დიდია (მაქს. 300 MB)' : 'სურათი ძალიან დიდია (მაქს. 10 MB)');
      return;
    }
    const busyKey = `${compareId}:${side}`;
    setBusyId(busyKey);
    setError('');
    try {
      const result = await uploadServicesMediaFile(file);
      if (!result?.url) {
        setError('ფაილის ატვირთვა ვერ მოხერხდა');
        return;
      }
      await setCompareSide(
        projectId,
        compareId,
        side,
        result.url,
        result.kind === 'video' || video ? 'video' : 'image'
      );
    } catch (e: unknown) {
      const message =
        e && typeof e === 'object' && 'message' in e
          ? String((e as { message?: string }).message)
          : 'ფაილის ატვირთვა ვერ მოხერხდა';
      setError(message);
    } finally {
      setBusyId('');
    }
  };

  const addCompareLink = async (
    projectId: string,
    compareId: string,
    side: 'before' | 'after'
  ) => {
    const draftKey = `${compareId}:${side}`;
    const normalized = normalizeServiceMediaUrl(compareUrlDraft[draftKey] || '');
    if (!normalized) {
      setError('ჩასვით სწორი ლინკი (https://...)');
      return;
    }
    setBusyId(draftKey);
    setError('');
    try {
      const url = (await resolveServiceMediaUrl(normalized)) || normalized;
      await setCompareSide(projectId, compareId, side, url);
      setCompareUrlDraft((prev) => ({ ...prev, [draftKey]: '' }));
    } catch (e: unknown) {
      const message =
        e && typeof e === 'object' && 'message' in e
          ? String((e as { message?: string }).message)
          : 'მედია ლინკის გახსნა ვერ მოხერხდა';
      setError(message);
    } finally {
      setBusyId('');
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 p-4 dark:border-zinc-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-800 dark:text-zinc-100">პროექტები</h2>
          <p className="mt-1 text-xs text-slate-500">
            თითო პროექტს აქვს აღწერა, მედია გალერეა და იყო/გახდა შედარება (სლაიდერი) —
            ატვირთე ორი ფოტო ან ორი ვიდეო და საიტზე შუაში სლაიდერით შეადარებენ.
          </p>
        </div>
        <button
          type="button"
          disabled={projects.length >= MAX_PROJECTS}
          onClick={() => onChange([...projects, emptyProject()])}
          className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
        >
          პროექტის დამატება
        </button>
      </div>
      {error ? <p className="mt-3 text-sm text-rose-600">{error}</p> : null}
      <div className="mt-4 space-y-4">
        {projects.map((project, index) => (
          <article key={project.id} className="rounded-xl border border-slate-200 p-3 dark:border-zinc-700">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500">პროექტი {index + 1}</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={index === 0}
                  onClick={() => {
                    const next = projects.slice();
                    const [row] = next.splice(index, 1);
                    next.splice(index - 1, 0, row);
                    onChange(next);
                  }}
                  className="rounded-md border border-slate-300 px-2 py-1 text-xs disabled:opacity-40 dark:border-zinc-600"
                >
                  ზემოთ
                </button>
                <button
                  type="button"
                  disabled={index === projects.length - 1}
                  onClick={() => {
                    const next = projects.slice();
                    const [row] = next.splice(index, 1);
                    next.splice(index + 1, 0, row);
                    onChange(next);
                  }}
                  className="rounded-md border border-slate-300 px-2 py-1 text-xs disabled:opacity-40 dark:border-zinc-600"
                >
                  ქვემოთ
                </button>
                <button
                  type="button"
                  onClick={() => onChange(projects.filter((item) => item.id !== project.id))}
                  className="rounded-md border border-rose-300 px-2 py-1 text-xs text-rose-700 dark:border-rose-800 dark:text-rose-300"
                >
                  წაშლა
                </button>
              </div>
            </div>
            <label className="mb-1 block text-xs font-medium text-slate-500">
              სათაური ({lang.toUpperCase()})
            </label>
            <input
              value={project.title[lang]}
              onChange={(event) =>
                patch(project.id, { title: { ...project.title, [lang]: event.target.value } })
              }
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-950"
            />
            <label className="mb-1 mt-3 block text-xs font-medium text-slate-500">
              აღწერა ({lang.toUpperCase()})
            </label>
            <textarea
              value={project.body[lang]}
              onChange={(event) =>
                patch(project.id, { body: { ...project.body, [lang]: event.target.value } })
              }
              rows={3}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-950"
            />
            {project.media.length ? (
              <div className="mt-3 space-y-2">
                <p className="text-[11px] text-slate-500">
                  გადაადგილება: ← → ან გადაათრიე ფოტო/ვიდეო სხვა ადგილას
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {project.media.map((item, mediaIndex) => (
                    <div
                      key={item.id}
                      draggable
                      onDragStart={() => setDragMedia({ projectId: project.id, mediaId: item.id })}
                      onDragEnd={() => setDragMedia(null)}
                      onDragOver={(event) => {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        if (!dragMedia || dragMedia.projectId !== project.id) return;
                        reorderMedia(project.id, dragMedia.mediaId, item.id);
                        setDragMedia(null);
                      }}
                      className={`cursor-grab rounded-lg border border-slate-200 bg-white p-1.5 active:cursor-grabbing dark:border-zinc-700 dark:bg-zinc-950 ${
                        dragMedia?.mediaId === item.id ? 'opacity-50 ring-2 ring-blue-500' : ''
                      } ${
                        dragMedia &&
                        dragMedia.projectId === project.id &&
                        dragMedia.mediaId !== item.id
                          ? 'ring-1 ring-dashed ring-slate-400'
                          : ''
                      }`}
                    >
                      <div className="relative overflow-hidden rounded-md bg-slate-100 dark:bg-zinc-800">
                        <ServiceCoverMedia
                          url={item.url}
                          mode="thumb"
                          className="pointer-events-none aspect-video w-full object-cover"
                        />
                        <span className="absolute left-1 top-1 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                          {mediaIndex + 1}
                          {item.kind === 'video' ? ' · ვიდეო' : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            patch(project.id, {
                              media: project.media.filter((media) => media.id !== item.id),
                            })
                          }
                          className="absolute right-1 top-1 rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-white"
                        >
                          მოხსნა
                        </button>
                        <div className="absolute inset-x-1 bottom-1 flex gap-1">
                          <button
                            type="button"
                            disabled={mediaIndex === 0}
                            onClick={() => moveMedia(project.id, item.id, -1)}
                            className="flex-1 rounded bg-black/70 px-1 py-1 text-[11px] font-semibold text-white disabled:opacity-30"
                            title="მარცხნივ"
                          >
                            ←
                          </button>
                          <button
                            type="button"
                            disabled={mediaIndex === project.media.length - 1}
                            onClick={() => moveMedia(project.id, item.id, 1)}
                            className="flex-1 rounded bg-black/70 px-1 py-1 text-[11px] font-semibold text-white disabled:opacity-30"
                            title="მარჯვნივ"
                          >
                            →
                          </button>
                        </div>
                      </div>
                      <MediaSourceUrl url={item.url} className="mt-1.5" />
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="mt-3 space-y-2">
              <p className="text-xs font-medium text-slate-500">მედია გალერეა (დათვალიერება)</p>
              <div className="flex flex-wrap gap-2">
                <label className="cursor-pointer rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white dark:bg-zinc-100 dark:text-zinc-900">
                  {busyId === project.id ? 'იტვირთება...' : 'ფოტო / GIF ატვირთვა'}
                  <input
                    type="file"
                    accept="image/*,.gif,image/gif"
                    multiple
                    disabled={busyId === project.id}
                    className="hidden"
                    onChange={(event) => {
                      void upload(project.id, event.target.files);
                      event.target.value = '';
                    }}
                  />
                </label>
                <label className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:border-zinc-600 dark:text-zinc-200">
                  {busyId === project.id ? 'იტვირთება...' : 'ვიდეოს ატვირთვა'}
                  <input
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime,video/ogg"
                    multiple
                    disabled={busyId === project.id}
                    className="hidden"
                    onChange={(event) => {
                      void upload(project.id, event.target.files);
                      event.target.value = '';
                    }}
                  />
                </label>
              </div>
              <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50/80 p-2 dark:border-zinc-600 dark:bg-zinc-900/40">
                <p className="mb-1.5 text-[11px] font-medium text-slate-500">
                  ან ლინკი — ფოტო, GIF (Tenor/Giphy), ვიდეო, YouTube
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    inputMode="url"
                    value={urlDraft[project.id] ?? ''}
                    onChange={(event) =>
                      setUrlDraft((prev) => ({ ...prev, [project.id]: event.target.value }))
                    }
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter') return;
                      event.preventDefault();
                      void addMediaLink(project.id);
                    }}
                    placeholder="https://… ან youtube.com/… ან tenor.com/…"
                    disabled={busyId === project.id}
                    className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs dark:border-zinc-600 dark:bg-zinc-950"
                  />
                  <button
                    type="button"
                    disabled={busyId === project.id}
                    onClick={() => void addMediaLink(project.id)}
                    className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {busyId === project.id ? '...' : 'ლინკის დამატება'}
                  </button>
                </div>
              </div>
            </div>

            {/* იყო / გახდა შედარება — ადვილად საპოვნელი ბლოკი */}
            <div className="mt-5 rounded-xl border-2 border-amber-400/80 bg-amber-50/70 p-3 dark:border-amber-500/50 dark:bg-amber-950/20">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-bold text-amber-900 dark:text-amber-200">
                    ↔ იყო / გახდა შედარება (სლაიდერი)
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-amber-900/80 dark:text-amber-100/70">
                    ატვირთე <strong>ორი ფოტო</strong> ან <strong>ორი ვიდეო</strong> (მარცხნივ —
                    იყო, მარჯვნივ — გახდა). საიტზე ორივე ერთად იხსნება და შუაში სლაიდერის
                    გაწევით ჩანს რამდენიც გინდა თითო მხრიდან.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={(project.compares || []).length >= MAX_COMPARES}
                  onClick={() =>
                    patch(project.id, {
                      compares: [...(project.compares || []), emptyCompare()],
                    })
                  }
                  className="shrink-0 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-40"
                >
                  + შედარების დამატება
                </button>
              </div>

              <div className="mt-3 space-y-4">
                {(project.compares || []).map((compare, compareIndex) => {
                  const beforeKey = `${compare.id}:before`;
                  const afterKey = `${compare.id}:after`;
                  const bothReady = Boolean(compare.before.url && compare.after.url);
                  return (
                    <div
                      key={compare.id}
                      className="rounded-lg border border-amber-300/70 bg-white/80 p-3 dark:border-amber-700/40 dark:bg-zinc-950/60"
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-slate-600 dark:text-zinc-300">
                          შედარება {compareIndex + 1}
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            patch(project.id, {
                              compares: (project.compares || []).filter(
                                (row) => row.id !== compare.id
                              ),
                            })
                          }
                          className="rounded-md border border-rose-300 px-2 py-1 text-[11px] text-rose-700 dark:border-rose-800 dark:text-rose-300"
                        >
                          წაშლა
                        </button>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        {(['before', 'after'] as const).map((side) => {
                          const sideData = compare[side];
                          const draftKey = side === 'before' ? beforeKey : afterKey;
                          const sideLabel = side === 'before' ? 'იყო (მარცხნივ)' : 'გახდა (მარჯვნივ)';
                          const labelField = side === 'before' ? 'labelBefore' : 'labelAfter';
                          return (
                            <div
                              key={side}
                              className="rounded-lg border border-slate-200 p-2 dark:border-zinc-700"
                            >
                              <p className="mb-1.5 text-xs font-bold text-slate-700 dark:text-zinc-200">
                                {sideLabel}
                              </p>
                              <CompareSidePreview url={sideData.url} kind={sideData.kind} />
                              {sideData.url ? (
                                <MediaSourceUrl url={sideData.url} className="mt-1.5" />
                              ) : null}
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                <label className="cursor-pointer rounded-md bg-slate-800 px-2 py-1 text-[11px] font-semibold text-white dark:bg-zinc-100 dark:text-zinc-900">
                                  {busyId === draftKey ? '...' : 'ფოტო'}
                                  <input
                                    type="file"
                                    accept="image/*,.gif,image/gif"
                                    disabled={Boolean(busyId)}
                                    className="hidden"
                                    onChange={(event) => {
                                      void uploadCompareSide(
                                        project.id,
                                        compare.id,
                                        side,
                                        event.target.files
                                      );
                                      event.target.value = '';
                                    }}
                                  />
                                </label>
                                <label className="cursor-pointer rounded-md border border-slate-300 px-2 py-1 text-[11px] font-semibold text-slate-700 dark:border-zinc-600 dark:text-zinc-200">
                                  {busyId === draftKey ? '...' : 'ვიდეო'}
                                  <input
                                    type="file"
                                    accept="video/mp4,video/webm,video/quicktime,video/ogg"
                                    disabled={Boolean(busyId)}
                                    className="hidden"
                                    onChange={(event) => {
                                      void uploadCompareSide(
                                        project.id,
                                        compare.id,
                                        side,
                                        event.target.files
                                      );
                                      event.target.value = '';
                                    }}
                                  />
                                </label>
                              </div>
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                <input
                                  type="text"
                                  inputMode="url"
                                  value={compareUrlDraft[draftKey] ?? ''}
                                  onChange={(event) =>
                                    setCompareUrlDraft((prev) => ({
                                      ...prev,
                                      [draftKey]: event.target.value,
                                    }))
                                  }
                                  onKeyDown={(event) => {
                                    if (event.key !== 'Enter') return;
                                    event.preventDefault();
                                    void addCompareLink(project.id, compare.id, side);
                                  }}
                                  placeholder="ან ლინკი https://…"
                                  disabled={Boolean(busyId)}
                                  className="min-w-0 flex-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] dark:border-zinc-600 dark:bg-zinc-950"
                                />
                                <button
                                  type="button"
                                  disabled={Boolean(busyId)}
                                  onClick={() =>
                                    void addCompareLink(project.id, compare.id, side)
                                  }
                                  className="rounded-md bg-blue-600 px-2 py-1 text-[11px] font-semibold text-white disabled:opacity-50"
                                >
                                  OK
                                </button>
                              </div>
                              <label className="mt-2 block text-[10px] font-medium text-slate-500">
                                წარწერა ({lang.toUpperCase()}) — არასავალდებულო
                              </label>
                              <input
                                value={compare[labelField][lang]}
                                onChange={(event) =>
                                  patchCompare(project.id, compare.id, {
                                    [labelField]: {
                                      ...compare[labelField],
                                      [lang]: event.target.value,
                                    },
                                  })
                                }
                                placeholder={side === 'before' ? 'იყო' : 'გახდა'}
                                className="mt-0.5 w-full rounded-md border border-slate-200 px-2 py-1 text-[11px] dark:border-zinc-600 dark:bg-zinc-950"
                              />
                            </div>
                          );
                        })}
                      </div>

                      {bothReady ? (
                        <div className="mt-3">
                          <p className="mb-1.5 text-[11px] font-medium text-slate-500">
                            გადახედვა — გაწიე შუა ხაზი
                          </p>
                          <BeforeAfterSlider
                            compare={compare}
                            lang={lang}
                            className="aspect-[16/10] w-full rounded-lg"
                          />
                        </div>
                      ) : (
                        <p className="mt-2 text-[11px] text-amber-800/80 dark:text-amber-200/70">
                          ორივე მხარე შეავსე რომ სლაიდერი გამოჩნდეს.
                        </p>
                      )}
                    </div>
                  );
                })}
                {!(project.compares || []).length ? (
                  <p className="text-[11px] text-amber-900/70 dark:text-amber-100/60">
                    ჯერ შედარება არ არის — დააჭირე „+ შედარების დამატება“.
                  </p>
                ) : null}
              </div>
            </div>
          </article>
        ))}
        {!projects.length ? (
          <p className="text-sm text-slate-500">ჯერ პროექტი არ არის დამატებული.</p>
        ) : null}
      </div>
    </section>
  );
}
