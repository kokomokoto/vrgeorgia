'use client';

import React from 'react';
import Link from 'next/link';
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
  emptyServiceSection,
  normalizeServiceSection,
  pickServicesLang,
  servicePath,
  servicesText,
  toServicesApiPayload,
  visibleServiceSections,
  type ServiceSection,
  type ServicesLang,
  type ServicesPageContent,
} from '@/lib/servicesContent';
import { ServiceSectionIcon } from '@/components/services/ServiceSectionVisuals';
import {
  ServiceCoverMedia,
  normalizeServiceMediaUrl,
  resolveServiceMediaUrl,
} from '@/components/services/ServiceCoverMedia';
import {
  ServiceCardHoverGallery,
  collectServiceCardMedia,
} from '@/components/services/ServiceCardHoverGallery';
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

function ServiceVisual({
  section,
  size = 'md',
}: {
  section: Pick<ServiceSection, 'styleKey' | 'imageUrl'>;
  size?: 'sm' | 'md' | 'lg';
}) {
  const st = SERVICE_SECTION_STYLE[resolveServiceStyleKey(section.styleKey)];
  const box = size === 'sm' ? 'h-12 w-12' : 'h-28 w-28';
  const media = (section.imageUrl || '').trim();
  if (media) {
    return (
      <div
        className={`relative ${box} shrink-0 overflow-hidden rounded-2xl shadow-md ring-2 ${st.ring}`}
      >
        <ServiceCoverMedia
          url={media}
          mode="thumb"
          className="absolute inset-0 h-full w-full object-cover object-center"
        />
      </div>
    );
  }
  return (
    <div
      className={`relative flex ${box} shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br shadow-md ring-2 ${st.ring} ${st.gradient}`}
    >
      <div className="absolute inset-0 rounded-2xl bg-[radial-gradient(circle_at_30%_20%,rgba(255,255,255,0.35),transparent_55%)]" />
      <ServiceSectionIcon id={section.styleKey} />
    </div>
  );
}

export function ServicesPageClient() {
  const { t, i18n } = useTranslation();
  const { user, profileLoaded, token: authToken } = useAuth();
  /** Header-ის მსგავსად — localStorage user-ითაც, profileLoaded-ის მოლოდინის გარეშე */
  const isAdmin = isAdminRole(user?.role);

  const [content, setContent] = React.useState<ServicesPageContent>(DEFAULT_SERVICES_CONTENT);
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState<ServicesPageContent | null>(null);
  const [editLang, setEditLang] = React.useState<ServicesLang>('ka');
  const [saving, setSaving] = React.useState(false);
  const [uploadingIndex, setUploadingIndex] = React.useState<number | null>(null);
  const [mediaUrlDraft, setMediaUrlDraft] = React.useState<Record<string, string>>({});
  const [status, setStatus] = React.useState('');
  const [error, setError] = React.useState('');
  const fileInputRefs = React.useRef<Record<string, HTMLInputElement | null>>({});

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
        if (!res.ok || !alive) return;
        const data = await res.json();
        if (alive) applyPayload(data);
      } catch {
        /* keep static fallback */
      }
    })();
    return () => {
      alive = false;
    };
  }, [profileLoaded, isAdmin, authToken, applyPayload]);

  const lang = pickServicesLang(i18n.language);
  const tx = (key: string, fallback: string) => {
    const value = t(key);
    return !value || value === key ? fallback : value;
  };
  const view = editing && draft ? draft : content;
  const publicSections = visibleServiceSections(view.sections);
  const displaySections = editing && draft ? draft.sections : publicSections;

  const startEdit = () => {
    setDraft(cloneServicesContent(content));
    setEditLang(lang);
    setEditing(true);
    setStatus('');
    setError('');
  };

  const cancelEdit = () => {
    setEditing(false);
    setDraft(null);
    setStatus('');
    setError('');
  };

  const updatePageField = (
    field: 'title' | 'lead' | 'footerNote',
    value: string
  ) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        page: {
          ...prev.page,
          [field]: { ...prev.page[field], [editLang]: value },
        },
      };
    });
  };

  const updateSection = (
    index: number,
    patch: Partial<ServiceSection> | ((section: ServiceSection) => ServiceSection)
  ) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        sections: prev.sections.map((it, i) => {
          if (i !== index) return it;
          return typeof patch === 'function' ? patch(it) : { ...it, ...patch };
        }),
      };
    });
  };

  const moveSection = (index: number, dir: -1 | 1) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = index + dir;
      if (next < 0 || next >= prev.sections.length) return prev;
      const copy = [...prev.sections];
      const tmp = copy[index];
      copy[index] = copy[next];
      copy[next] = tmp;
      return { ...prev, sections: copy };
    });
  };

  const addSection = () => {
    setDraft((prev) => {
      if (!prev) return prev;
      return { ...prev, sections: [...prev.sections, emptyServiceSection()] };
    });
    setStatus('');
    setError('');
  };

  const uploadMedia = async (index: number, file: File | null) => {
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
    setUploadingIndex(index);
    setError('');
    try {
      const result = await uploadServicesMediaFile(file);
      if (!result?.url) {
        setError('მედიის ატვირთვა ვერ მოხერხდა');
        return;
      }
      updateSection(index, { imageUrl: result.url });
    } catch (e: unknown) {
      const msg =
        e && typeof e === 'object' && 'message' in e
          ? String((e as { message?: string }).message)
          : 'მედიის ატვირთვა ვერ მოხერხდა';
      setError(msg);
    } finally {
      setUploadingIndex(null);
    }
  };

  const applyMediaUrl = async (index: number, sectionKey: string) => {
    const raw = mediaUrlDraft[sectionKey] ?? '';
    const normalized = normalizeServiceMediaUrl(raw);
    if (!normalized) {
      setError('ჩასვით სწორი ლინკი (https://...)');
      return;
    }
    setError('');
    setUploadingIndex(index);
    try {
      const url = (await resolveServiceMediaUrl(normalized)) || normalized;
      updateSection(index, { imageUrl: url });
      setMediaUrlDraft((prev) => ({ ...prev, [sectionKey]: url }));
    } catch (e: unknown) {
      const msg =
        e && typeof e === 'object' && 'message' in e
          ? String((e as { message?: string }).message)
          : 'მედია ლინკის გახსნა ვერ მოხერხდა';
      setError(msg);
    } finally {
      setUploadingIndex(null);
    }
  };

  const save = async () => {
    if (!draft) return;
    const token = localStorage.getItem('token');
    if (!token) {
      setError('საჭიროა ადმინის ანგარიში');
      return;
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
      setStatus(tx('save', 'შენახვა') + ' ✓');
    } catch {
      setError('სერვერთან კავშირი ვერ მოხერხდა');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="w-full pb-4 md:pb-6">
      <div className="w-full">
        <h1 className="sr-only">{servicesText(lang, view.page.title)}</h1>

        {isAdmin && !editing ? (
          <ServicesFloatingEditButton
            label={tx('edit', 'რედაქტირება')}
            onClick={startEdit}
          />
        ) : null}

        {isAdmin && editing && draft && (
          <div className="sticky top-16 z-20 mb-6 space-y-3 rounded-xl border border-blue-200 bg-blue-50/95 p-3 shadow-lg backdrop-blur dark:border-blue-900 dark:bg-blue-950/90">
            <div className="flex flex-wrap items-center gap-2">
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
              <button
                type="button"
                onClick={addSection}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700"
              >
                + ახალი მომსახურება
              </button>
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
                  disabled={saving || uploadingIndex !== null}
                  className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {saving ? '...' : tx('save', 'შენახვა')}
                </button>
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-blue-900/70 dark:text-blue-100/70">
                  გვერდის სათაური ({editLang.toUpperCase()})
                </label>
                <input
                  value={draft.page.title[editLang]}
                  onChange={(e) => updatePageField('title', e.target.value)}
                  className="w-full rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-sm font-semibold dark:border-zinc-600 dark:bg-zinc-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-blue-900/70 dark:text-blue-100/70">
                  აღწერა ({editLang.toUpperCase()})
                </label>
                <input
                  value={draft.page.lead[editLang]}
                  onChange={(e) => updatePageField('lead', e.target.value)}
                  className="w-full rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-950"
                />
              </div>
            </div>
            <p className="text-xs text-blue-800/80 dark:text-blue-200/80">
              ახალი სერვისი იწყება დამალულად. მედია (ფოტო/ვიდეო/ლინკი) შეცვლის შაბლონის აიქონს. „დამალული“ = საიტზე არ ჩანს.
            </p>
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

        <div
          className={
            editing && draft
              ? 'space-y-6 md:space-y-8'
              : 'grid grid-cols-1 gap-3 sm:grid-cols-2 md:gap-4'
          }
        >
          {editing && draft
            ? draft.sections.map((section, index) => {
                const st = SERVICE_SECTION_STYLE[resolveServiceStyleKey(section.styleKey)];
                return (
                  <div
                    key={section.editKey || `svc-edit-${index}`}
                    className={`relative overflow-hidden rounded-2xl border bg-white p-5 shadow-sm dark:bg-zinc-900 ${
                      section.hidden
                        ? 'border-amber-300/80 opacity-90 dark:border-amber-700/60'
                        : 'border-slate-200 dark:border-zinc-700'
                    }`}
                  >
                    <div className={`absolute left-0 top-0 h-full w-1 bg-gradient-to-b ${st.stripe}`} />
                    {section.hidden && (
                      <div className="mb-2 ml-2 inline-flex rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                        დამალული — საიტზე არ ჩანს
                      </div>
                    )}
                    <div className="mb-3 flex flex-wrap items-center gap-2 pl-2">
                      <span className="text-xs font-semibold text-slate-400">{index + 1}</span>
                      <input
                        value={section.id}
                        onChange={(e) => updateSection(index, { id: e.target.value })}
                        className="min-w-0 flex-1 rounded border border-slate-200 px-2 py-1 text-xs dark:border-zinc-600 dark:bg-zinc-950"
                        placeholder="slug / id"
                      />
                      <select
                        value={section.styleKey}
                        onChange={(e) =>
                          updateSection(index, {
                            styleKey: resolveServiceStyleKey(e.target.value),
                          })
                        }
                        className="rounded border border-slate-200 px-2 py-1 text-xs dark:border-zinc-600 dark:bg-zinc-950"
                        title="ფერის შაბლონი (თუ ფოტო არაა)"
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
                          checked={section.hidden}
                          onChange={(e) =>
                            updateSection(index, { hidden: e.target.checked })
                          }
                        />
                        დამალული
                      </label>
                      <button
                        type="button"
                        onClick={() => moveSection(index, -1)}
                        disabled={index === 0}
                        className="rounded border px-2 py-0.5 text-xs disabled:opacity-30"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        onClick={() => moveSection(index, 1)}
                        disabled={index === draft.sections.length - 1}
                        className="rounded border px-2 py-0.5 text-xs disabled:opacity-30"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  sections: prev.sections.filter((_, i) => i !== index),
                                }
                              : prev
                          )
                        }
                        className="rounded border border-red-200 px-2 py-0.5 text-xs text-red-600"
                      >
                        წაშლა
                      </button>
                    </div>

                    <div className="mb-4 flex flex-wrap items-start gap-4 pl-2">
                      <ServiceVisual section={section} size="md" />
                      <div className="min-w-0 flex-1 space-y-2">
                        <p className="text-xs font-medium text-slate-500">
                          მედია (შაბლონის ნაცვლად)
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <input
                            ref={(el) => {
                              const k = section.editKey || `svc-edit-${index}`;
                              fileInputRefs.current[k] = el;
                            }}
                            type="file"
                            accept="image/*,video/mp4,video/webm,video/quicktime,video/ogg,.gif"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0] || null;
                              void uploadMedia(index, file);
                              e.target.value = '';
                            }}
                          />
                          <button
                            type="button"
                            disabled={uploadingIndex === index}
                            onClick={() => {
                              const k = section.editKey || `svc-edit-${index}`;
                              fileInputRefs.current[k]?.click();
                            }}
                            className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-900 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
                          >
                            {uploadingIndex === index ? 'იტვირთება...' : 'ფოტო / ვიდეოს ატვირთვა'}
                          </button>
                          {section.imageUrl ? (
                            <button
                              type="button"
                              onClick={() => {
                                const k = section.editKey || `svc-edit-${index}`;
                                updateSection(index, { imageUrl: '' });
                                setMediaUrlDraft((prev) => ({ ...prev, [k]: '' }));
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
                              value={
                                mediaUrlDraft[section.editKey || `svc-edit-${index}`] ??
                                section.imageUrl ??
                                ''
                              }
                              onChange={(e) => {
                                const k = section.editKey || `svc-edit-${index}`;
                                setMediaUrlDraft((prev) => ({ ...prev, [k]: e.target.value }));
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void applyMediaUrl(
                                    index,
                                    section.editKey || `svc-edit-${index}`
                                  );
                                }
                              }}
                              placeholder="https://… ან youtube.com/… ან tenor.com/…"
                              className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs dark:border-zinc-600 dark:bg-zinc-950"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                void applyMediaUrl(
                                  index,
                                  section.editKey || `svc-edit-${index}`
                                )
                              }
                              className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                            >
                              ლინკის გამოყენება
                            </button>
                          </div>
                        </div>
                        <p className="text-[11px] text-slate-400">
                          ატვირთე ფაილი ან ჩასვი ლინკი. თუ მედია არაა, გამოჩნდება ფერადი შაბლონი (
                          {STYLE_LABELS[section.styleKey] || section.styleKey}).
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2 pl-2">
                      <label className="block text-xs font-medium text-slate-500">
                        სათაური ({editLang.toUpperCase()})
                      </label>
                      <input
                        value={section.title[editLang]}
                        onChange={(e) =>
                          updateSection(index, (s) => ({
                            ...s,
                            title: { ...s.title, [editLang]: e.target.value },
                          }))
                        }
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold dark:border-zinc-600 dark:bg-zinc-950"
                      />
                      <label className="block text-xs font-medium text-slate-500">
                        ტექსტი ({editLang.toUpperCase()})
                      </label>
                      <textarea
                        value={section.body[editLang]}
                        onChange={(e) =>
                          updateSection(index, (s) => ({
                            ...s,
                            body: { ...s.body, [editLang]: e.target.value },
                          }))
                        }
                        rows={4}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-950"
                      />
                    </div>
                  </div>
                );
              })
            : displaySections.map((section, index) => {
                const st = SERVICE_SECTION_STYLE[resolveServiceStyleKey(section.styleKey)];
                const cardMedia = collectServiceCardMedia(section);
                return (
                  <Link
                    key={section.id}
                    href={servicePath(section.id)}
                    className="group relative flex min-h-[7.5rem] scroll-mt-24 overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm transition duration-300 hover:-translate-y-0.5 hover:shadow-md dark:border-zinc-700 dark:bg-zinc-900"
                  >
                    <div
                      className={`absolute left-0 top-0 h-full w-1 bg-gradient-to-b ${st.stripe}`}
                      aria-hidden
                    />
                    <div className="relative w-[38%] max-w-[10.5rem] shrink-0 self-stretch overflow-hidden sm:w-[42%] sm:max-w-none">
                      <ServiceCardHoverGallery
                        urls={cardMedia}
                        gradient={st.gradient}
                        icon={<ServiceSectionIcon id={section.styleKey} />}
                      />
                      {/* keeps card media column height when cover uses absolute fill */}
                      <div className="min-h-[7.5rem] w-full" aria-hidden />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5 px-3 py-3 sm:px-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold tracking-[0.12em] text-slate-500 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-slate-50 text-slate-600 transition duration-300 group-hover:border-slate-900 group-hover:bg-slate-900 group-hover:text-white dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-200 dark:group-hover:bg-white dark:group-hover:text-zinc-900">
                          <span aria-hidden className="text-sm leading-none">
                            →
                          </span>
                          <span className="sr-only">{tx('services_open_page', 'გვერდის გახსნა')}</span>
                        </span>
                      </div>
                      <div className="min-w-0 space-y-1">
                        <h2 className="text-sm font-semibold leading-snug tracking-tight text-slate-900 dark:text-zinc-50 sm:text-base">
                          {servicesText(lang, section.title)}
                        </h2>
                        <p className="line-clamp-2 text-xs leading-snug text-slate-600 dark:text-zinc-400 sm:text-sm">
                          {servicesText(lang, section.body)}
                        </p>
                      </div>
                    </div>
                  </Link>
                );
              })}
        </div>

        {editing && draft && (
          <div className="mt-6 flex justify-center">
            <button
              type="button"
              onClick={addSection}
              className="rounded-xl border-2 border-dashed border-emerald-400 bg-emerald-50 px-6 py-4 text-sm font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-200"
            >
              + ახალი მომსახურების დამატება
            </button>
          </div>
        )}

      </div>
    </div>
  );
}
