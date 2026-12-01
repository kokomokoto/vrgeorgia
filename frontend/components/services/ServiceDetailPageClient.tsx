'use client';

import React from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useTranslation } from 'react-i18next';
import { getApiBase } from '@/lib/config';
import { uploadServicesMediaFile } from '@/lib/api';
import { useAuth } from '@/components/AuthProvider';
import { isAdminRole } from '@/lib/userRoles';
import {
  SERVICE_SECTION_STYLE,
  resolveServiceStyleKey,
} from '@/lib/servicesCatalog';
import {
  DEFAULT_SERVICES_CONTENT,
  SERVICE_STYLE_KEYS,
  cloneServicesContent,
  normalizeServiceSection,
  pickServicesLang,
  servicePath,
  servicesText,
  toServicesApiPayload,
  type ServiceSection,
  type ServicesLang,
  type ServicesPageContent,
} from '@/lib/servicesContent';
import {
  ServiceSectionIcon,
  ServiceSectionVisualAccent,
} from '@/components/services/ServiceSectionVisuals';
import {
  MediaSourceUrl,
  ServiceProjectsEditor,
  ServiceProjectsView,
  hasVisibleProjects,
} from '@/components/services/ServiceProjects';
import {
  ServiceCoverMedia,
  normalizeServiceMediaUrl,
  resolveServiceMediaUrl,
} from '@/components/services/ServiceCoverMedia';
import { ServicesFloatingEditButton } from '@/components/services/ServicesFloatingEditButton';

const EDIT_LANGS: { id: ServicesLang; label: string }[] = [
  { id: 'ka', label: 'KA' },
  { id: 'en', label: 'EN' },
  { id: 'ru', label: 'RU' },
];

const STYLE_LABELS: Record<string, string> = {
  arch: 'Amber',
  docs: 'Blue',
  planning: 'Teal',
  interior: 'Rose',
  landscape: 'Green',
  vis: 'Violet',
  heritage: 'Stone',
  consult: 'Cyan',
};

const IMAGE_LIMIT = 10 * 1024 * 1024;
const VIDEO_LIMIT = 300 * 1024 * 1024;

export function ServiceDetailPageClient() {
  const { t, i18n } = useTranslation();
  const params = useParams();
  const router = useRouter();
  const slug = typeof params?.slug === 'string' ? params.slug : '';
  const { user, profileLoaded, token: authToken } = useAuth();
  /** Header-ის მსგავსად — localStorage user-ითაც, profileLoaded-ის მოლოდინის გარეშე */
  const isAdmin = isAdminRole(user?.role);

  const [content, setContent] = React.useState<ServicesPageContent>(DEFAULT_SERVICES_CONTENT);
  const [loaded, setLoaded] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState<ServicesPageContent | null>(null);
  const [editLang, setEditLang] = React.useState<ServicesLang>('ka');
  const [saving, setSaving] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [mediaUrlDraft, setMediaUrlDraft] = React.useState('');
  const [status, setStatus] = React.useState('');
  const [error, setError] = React.useState('');
  const [editIndex, setEditIndex] = React.useState(-1);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const applyPayload = React.useCallback((data: ServicesPageContent) => {
    if (!data?.page || !Array.isArray(data.sections) || data.sections.length === 0) return;
    setContent({
      page: data.page,
      sections: data.sections.map((s) =>
        normalizeServiceSection({
          ...s,
          styleKey: resolveServiceStyleKey(String(s.styleKey || 'arch')),
        })
      ),
      updatedAt: data.updatedAt ?? null,
    });
  }, []);

  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const token =
          authToken ||
          (typeof window !== 'undefined' ? localStorage.getItem('token') : null);
        const useAdmin = Boolean(isAdmin && token);
        const res = await fetch(
          `${getApiBase()}/api/${useAdmin ? 'admin/' : ''}content/services`,
          {
            cache: 'no-store',
            headers: useAdmin && token ? { Authorization: `Bearer ${token}` } : undefined,
          }
        );
        if (res.ok && alive) {
          const data = await res.json();
          applyPayload(data);
        }
      } catch {
        /* keep defaults */
      } finally {
        if (alive) setLoaded(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [profileLoaded, isAdmin, authToken, applyPayload]);

  React.useEffect(() => {
    setEditing(false);
    setDraft(null);
    setEditIndex(-1);
    setStatus('');
    setError('');
  }, [slug]);

  const lang = pickServicesLang(i18n.language);
  const tx = (key: string, fallback: string) => {
    const value = t(key);
    return !value || value === key ? fallback : value;
  };

  const view = editing && draft ? draft : content;
  const indexBySlug = view.sections.findIndex((s) => s.id === slug);
  const index =
    editing && editIndex >= 0 && editIndex < view.sections.length ? editIndex : indexBySlug;
  const section = index >= 0 ? view.sections[index] : null;
  const visibleForNav = content.sections.filter((s) => !s.hidden || isAdmin);
  const navIndex = !editing && section ? visibleForNav.findIndex((s) => s.id === section.id) : -1;
  const prev = navIndex > 0 ? visibleForNav[navIndex - 1] : null;
  const next =
    navIndex >= 0 && navIndex < visibleForNav.length - 1 ? visibleForNav[navIndex + 1] : null;

  const startEdit = () => {
    const i = content.sections.findIndex((s) => s.id === slug);
    if (i < 0) return;
    const cloned = cloneServicesContent(content);
    setDraft(cloned);
    setEditIndex(i);
    setEditLang(lang);
    setMediaUrlDraft(cloned.sections[i]?.imageUrl || '');
    setEditing(true);
    setStatus('');
    setError('');
  };

  const cancelEdit = () => {
    setEditing(false);
    setDraft(null);
    setEditIndex(-1);
    setStatus('');
    setError('');
  };

  const updateCurrent = (
    patch: Partial<ServiceSection> | ((section: ServiceSection) => ServiceSection)
  ) => {
    setDraft((prev) => {
      if (!prev || editIndex < 0 || editIndex >= prev.sections.length) return prev;
      return {
        ...prev,
        sections: prev.sections.map((it, idx) => {
          if (idx !== editIndex) return it;
          return typeof patch === 'function' ? patch(it) : { ...it, ...patch };
        }),
      };
    });
  };

  const uploadMedia = async (file: File | null) => {
    if (!file) return;
    const isVideo = file.type.startsWith('video/');
    if (!isVideo && !file.type.startsWith('image/')) {
      setError('დასაშვებია სურათი ან ვიდეო (MP4, WebM, MOV)');
      return;
    }
    if (file.size > (isVideo ? VIDEO_LIMIT : IMAGE_LIMIT)) {
      setError(isVideo ? 'ვიდეო ძალიან დიდია (მაქს. 300 MB)' : 'სურათი ძალიან დიდია (მაქს. 10 MB)');
      return;
    }
    setUploading(true);
    setError('');
    try {
      const result = await uploadServicesMediaFile(file);
      if (!result?.url) {
        setError('მედიის ატვირთვა ვერ მოხერხდა');
        return;
      }
      updateCurrent({ imageUrl: result.url });
      setMediaUrlDraft(result.url);
    } catch (e: unknown) {
      const msg =
        e && typeof e === 'object' && 'message' in e
          ? String((e as { message?: string }).message)
          : 'მედიის ატვირთვა ვერ მოხერხდა';
      setError(msg);
    } finally {
      setUploading(false);
    }
  };

  const applyMediaUrl = async () => {
    const normalized = normalizeServiceMediaUrl(mediaUrlDraft);
    if (!normalized) {
      setError('ჩასვით სწორი ლინკი (https://...)');
      return;
    }
    setError('');
    setUploading(true);
    try {
      const url = (await resolveServiceMediaUrl(normalized)) || normalized;
      updateCurrent({ imageUrl: url });
      setMediaUrlDraft(url);
    } catch (e: unknown) {
      const msg =
        e && typeof e === 'object' && 'message' in e
          ? String((e as { message?: string }).message)
          : 'მედია ლინკის გახსნა ვერ მოხერხდა';
      setError(msg);
    } finally {
      setUploading(false);
    }
  };

  const save = async () => {
    if (!draft || editIndex < 0) return;
    const token = localStorage.getItem('token');
    if (!token) {
      setError('საჭიროა ადმინის ანგარიში');
      return;
    }
    const currentDraftSection = draft.sections[editIndex];
    if (!currentDraftSection) {
      setError('სერვისი ვერ მოიძებნა');
      return;
    }
    if (!currentDraftSection.hidden) {
      if (!currentDraftSection.title.ka.trim() || !currentDraftSection.body.ka.trim()) {
        setError('გამოქვეყნებულ მომსახურებას სჭირდება ქართული სათაური და ტექსტი');
        return;
      }
    }

    setSaving(true);
    setError('');
    setStatus('');
    try {
      const res = await fetch(`${getApiBase()}/api/admin/content/services`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(toServicesApiPayload(draft)),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.message || 'შენახვა ვერ მოხერხდა');
        return;
      }
      const next: ServicesPageContent = {
        page: data.page || draft.page,
        sections: Array.isArray(data.sections)
          ? data.sections.map((s: ServiceSection) => normalizeServiceSection(s))
          : draft.sections.map((s) => {
              const { editKey: _k, ...rest } = s;
              return rest;
            }),
        updatedAt: data.updatedAt ?? null,
      };
      setContent(next);
      setEditing(false);
      setDraft(null);
      setEditIndex(-1);
      setStatus(tx('save', 'შენახვა') + ' ✓');

      const newId = currentDraftSection.id.trim();
      if (newId && newId !== slug) {
        router.replace(servicePath(newId));
      }
    } catch {
      setError('სერვერთან კავშირი ვერ მოხერხდა');
    } finally {
      setSaving(false);
    }
  };

  if (loaded && !section) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-zinc-50">
          სერვისი ვერ მოიძებნა
        </h1>
        <p className="mt-3 text-slate-600 dark:text-zinc-400">
          ეს მომსახურების გვერდი აღარ არსებობს, დამალულია ან გადატანილია.
        </p>
        <Link
          href="/services"
          className="mt-6 inline-flex rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
        >
          ← {tx('services_back', 'ყველა მომსახურება')}
        </Link>
      </div>
    );
  }

  if (!section) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-slate-500">
        <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-blue-600" />
      </div>
    );
  }

  const editingSection =
    editing && draft && editIndex >= 0 ? draft.sections[editIndex] || section : section;
  const st = SERVICE_SECTION_STYLE[resolveServiceStyleKey(editingSection.styleKey)];
  const imageUrl = (editingSection.imageUrl || '').trim();

  const navLinkClass =
    'rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 sm:px-4';
  const allServicesLinkClass =
    'inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white/90 px-3 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800';

  return (
    <div className="w-full pb-4 md:pb-6">
      <div className="w-full">
        {!editing && (
          <nav className="mb-2.5 grid grid-cols-1 items-stretch gap-1.5 sm:mb-3 sm:grid-cols-[1fr_auto_1fr] sm:items-center sm:gap-2">
            <div className="flex justify-start">
              {prev ? (
                <Link href={servicePath(prev.id)} className={`${navLinkClass} max-w-full truncate`}>
                  ← {servicesText(lang, prev.title)}
                </Link>
              ) : (
                <span className="hidden sm:block" aria-hidden />
              )}
            </div>
            <div className="flex justify-center">
              <Link href="/services" className={allServicesLinkClass}>
                {tx('services_back', 'ყველა მომსახურება')}
              </Link>
            </div>
            <div className="flex justify-end">
              {next ? (
                <Link href={servicePath(next.id)} className={`${navLinkClass} max-w-full truncate text-right`}>
                  {servicesText(lang, next.title)} →
                </Link>
              ) : (
                <span className="hidden sm:block" aria-hidden />
              )}
            </div>
          </nav>
        )}

        {isAdmin && !editing ? (
          <ServicesFloatingEditButton
            label={tx('edit', 'რედაქტირება')}
            onClick={startEdit}
          />
        ) : null}

        {isAdmin && editing && (
          <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-blue-200 bg-blue-50/95 p-3 shadow-sm dark:border-blue-900 dark:bg-blue-950/90">
            <div className="flex rounded-lg border border-blue-200 bg-white p-0.5 dark:border-zinc-700 dark:bg-zinc-900">
              {EDIT_LANGS.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  onClick={() => setEditLang(l.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                    editLang === l.id
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 hover:bg-slate-50 dark:text-zinc-300 dark:hover:bg-zinc-800'
                  }`}
                >
                  {l.label}
                </button>
              ))}
            </div>
            <div className="ml-auto flex gap-2">
              <button
                type="button"
                onClick={cancelEdit}
                disabled={saving}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-200"
              >
                {tx('cancel', 'გაუქმება')}
              </button>
              <button
                type="button"
                onClick={save}
                disabled={saving || uploading}
                className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {saving ? '...' : tx('save', 'შენახვა')}
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            {error}
          </div>
        )}
        {status && !editing && (
          <div className="mb-4 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700 dark:border-green-900 dark:bg-green-950/40 dark:text-green-300">
            {status}
          </div>
        )}

        <article
          data-theme-surface
          className={`overflow-hidden rounded-3xl border shadow-sm ${
            editingSection.hidden ? 'ring-2 ring-amber-400' : ''
          }`}
        >
          <div className={`h-2 w-full bg-gradient-to-r ${st.stripe}`} aria-hidden />
          {!editing && imageUrl ? (
            <div className="relative h-40 w-full overflow-hidden bg-slate-100 sm:h-52 dark:bg-zinc-800">
              <ServiceCoverMedia
                url={imageUrl}
                mode="fill"
                className="absolute inset-0 h-full w-full object-cover object-center"
              />
            </div>
          ) : null}

          <div className="p-4 md:p-6">
            {editing && editingSection.hidden && (
              <div className="mb-4 inline-flex rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                დამალული — საიტზე არ ჩანს
              </div>
            )}

            {editing ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={editingSection.id}
                    onChange={(e) => updateCurrent({ id: e.target.value })}
                    className="min-w-0 flex-1 rounded border border-slate-200 px-2 py-1 text-xs dark:border-zinc-600 dark:bg-zinc-950"
                    placeholder="slug / id"
                  />
                  <select
                    value={editingSection.styleKey}
                    onChange={(e) =>
                      updateCurrent({
                        styleKey: resolveServiceStyleKey(e.target.value),
                      })
                    }
                    className="rounded border border-slate-200 px-2 py-1 text-xs dark:border-zinc-600 dark:bg-zinc-950"
                  >
                    {SERVICE_STYLE_KEYS.map((key) => (
                      <option key={key} value={key}>
                        {STYLE_LABELS[key] || key}
                      </option>
                    ))}
                  </select>
                  <label className="flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-100">
                    <input
                      type="checkbox"
                      checked={editingSection.hidden}
                      onChange={(e) => updateCurrent({ hidden: e.target.checked })}
                    />
                    დამალული
                  </label>
                </div>

                <div className="flex flex-wrap items-start gap-4">
                  {(editingSection.imageUrl || '').trim() ? (
                    <div
                      className={`relative h-28 w-28 shrink-0 overflow-hidden rounded-2xl shadow-lg ring-4 ${st.ring}`}
                    >
                      <ServiceCoverMedia
                        url={editingSection.imageUrl}
                        mode="thumb"
                        className="absolute inset-0 h-full w-full object-cover object-center"
                      />
                    </div>
                  ) : (
                    <div
                      className={`relative flex h-28 w-28 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br shadow-lg ring-4 ${st.ring} ${st.gradient}`}
                    >
                      <ServiceSectionIcon id={editingSection.styleKey} />
                    </div>
                  )}
                  <div className="min-w-0 flex-1 space-y-2">
                    <p className="text-xs font-medium text-slate-500">მედია (შაბლონის ნაცვლად)</p>
                    <div className="flex flex-wrap gap-2">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*,video/mp4,video/webm,video/quicktime,video/ogg,.gif"
                        className="hidden"
                        onChange={(e) => {
                          void uploadMedia(e.target.files?.[0] || null);
                          e.target.value = '';
                        }}
                      />
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => fileInputRef.current?.click()}
                        className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-900 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
                      >
                        {uploading ? 'იტვირთება...' : 'ფოტო / ვიდეოს ატვირთვა'}
                      </button>
                      {editingSection.imageUrl ? (
                        <button
                          type="button"
                          onClick={() => {
                            updateCurrent({ imageUrl: '' });
                            setMediaUrlDraft('');
                          }}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-600 dark:text-zinc-200"
                        >
                          მედიის მოხსნა
                        </button>
                      ) : null}
                    </div>
                    <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50/80 p-2 dark:border-zinc-600 dark:bg-zinc-900/40">
                      <p className="mb-1.5 text-[11px] font-medium text-slate-500">
                        ან ლინკი — ფოტო, GIF, ვიდეო, YouTube
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <input
                          type="text"
                          inputMode="url"
                          value={mediaUrlDraft}
                          onChange={(e) => setMediaUrlDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void applyMediaUrl();
                            }
                          }}
                          placeholder="https://… ან youtube.com/… ან tenor.com/…"
                          className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs dark:border-zinc-600 dark:bg-zinc-950"
                        />
                        <button
                          type="button"
                          onClick={() => void applyMediaUrl()}
                          className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                        >
                          ლინკის გამოყენება
                        </button>
                      </div>
                    </div>
                    {(editingSection.imageUrl || '').trim() ? (
                      <div className="space-y-1">
                        <p className="text-[11px] font-medium text-slate-500">მიმდინარე მედიის ლინკი</p>
                        <MediaSourceUrl url={editingSection.imageUrl} />
                      </div>
                    ) : null}
                    <p className="text-[11px] text-slate-400">
                      ატვირთე ფაილი ან ჩასვი ლინკი. თუ მედია არაა, გამოჩნდება ფერადი შაბლონი.
                    </p>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-500">
                    სათაური ({editLang.toUpperCase()})
                  </label>
                  <input
                    value={editingSection.title[editLang]}
                    onChange={(e) =>
                      updateCurrent((s) => ({
                        ...s,
                        title: { ...s.title, [editLang]: e.target.value },
                      }))
                    }
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-lg font-bold dark:border-zinc-600 dark:bg-zinc-950"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-500">
                    ტექსტი ({editLang.toUpperCase()})
                  </label>
                  <textarea
                    value={editingSection.body[editLang]}
                    onChange={(e) =>
                      updateCurrent((s) => ({
                        ...s,
                        body: { ...s.body, [editLang]: e.target.value },
                      }))
                    }
                    rows={6}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-950"
                  />
                </div>
                <ServiceProjectsEditor
                  projects={editingSection.projects || []}
                  lang={editLang}
                  onChange={(projects) => updateCurrent({ projects })}
                />
              </div>
            ) : (
              <>
                <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:gap-4">
                  {!imageUrl ? (
                    <div
                      className={`relative flex h-16 w-16 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br shadow-md ring-2 sm:h-20 sm:w-20 ${st.ring} ${st.gradient}`}
                    >
                      <div className="absolute inset-0 rounded-xl bg-[radial-gradient(circle_at_30%_20%,rgba(255,255,255,0.35),transparent_55%)]" />
                      <ServiceSectionIcon id={section.styleKey} />
                    </div>
                  ) : null}
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-zinc-500">
                      {tx('services_nav', 'მომსახურება')} · {String(index + 1).padStart(2, '0')} /{' '}
                      {String(view.sections.filter((s) => !s.hidden || isAdmin).length).padStart(
                        2,
                        '0'
                      )}
                      {section.hidden && isAdmin ? ' · დამალული' : ''}
                    </p>
                    <h1 className="mt-0.5 max-w-4xl text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-50 md:text-3xl">
                      {servicesText(lang, section.title)}
                    </h1>
                    <div
                      className={`mt-2 h-1 w-16 rounded-full bg-gradient-to-r ${st.stripe}`}
                      aria-hidden
                    />
                  </div>
                </div>

                <p className="mt-4 max-w-3xl text-sm leading-relaxed text-slate-600 dark:text-zinc-300 md:text-base md:leading-7">
                  {servicesText(lang, section.body)}
                </p>

                <ServiceProjectsView projects={section.projects || []} lang={lang} />

                {!imageUrl && !hasVisibleProjects(section.projects || [], lang) ? (
                  <ServiceSectionVisualAccent id={section.styleKey} stripe={st.stripe} />
                ) : null}
              </>
            )}
          </div>
        </article>
      </div>
    </div>
  );
}
