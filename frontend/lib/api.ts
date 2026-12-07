import type { Property, User } from './types';
import { API_BASE, getApiBase, isProductionHostname } from './config';
import {
  resolvePropertyImageUrl,
  type PropertyImageVariant,
} from './imageUrl';
import { isAdminRole } from './userRoles';

export type { Property, User };
export type { PropertyImageVariant } from './imageUrl';
export { resolvePropertyImageUrl, applyCloudinaryTransform } from './imageUrl';

/**
 * სურათის URL:
 * - ავატარი/აგენტი: variant-ის გარეშე
 * - ობიექტის ფოტო: variant 'thumb' | 'large' (Cloudinary f_webp)
 * - 360°: isPanorama: true → master URL უცვლელად
 * - watermark: true მხოლოდ განცხადების გვერდზე (მთავარი/სია სუფთა)
 */
export function resolveImageUrl(
  path: string | null | undefined,
  variant?: PropertyImageVariant,
  options?: { isPanorama?: boolean; watermark?: boolean }
): string {
  if (variant) {
    return resolvePropertyImageUrl(path, variant, options);
  }
  return resolvePropertyImageUrl(path, 'original', options);
}

export type RegisterBody = { 
  email: string; 
  password: string; 
  phone?: string;
  name?: string;
  role?: 'user' | 'agent' | 'admin' | 'agent_admin';
  company?: string;
  experience?: number;
  specializations?: string[];
  areas?: string[];
  languages?: string[];
};
export type LoginBody = { email: string; password: string };

function getToken() {
  if (typeof window === 'undefined') return null;
  const raw = window.localStorage.getItem('token');
  const t = raw?.trim();
  return t || null;
}

/** დეტალური ტექნიკური შეცდომები: ლოკალური dev ან ადმინი (admin / agent_admin). */
function canSeeTechnicalErrors(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  if (host === 'localhost' || host === '127.0.0.1') return true;
  try {
    const raw = window.localStorage.getItem('user');
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { role?: string };
    return isAdminRole(parsed?.role);
  } catch {
    return false;
  }
}

const PUBLIC_NETWORK_ERROR =
  'სერვერთან დროებით კავშირი ვერ ხერხდება. სცადეთ ხელახლა ცოტა ხანში.';

function formatApiErrorBody(json: unknown, rawText: string, status: number): string {
  if (json && typeof json === 'object') {
    const o = json as Record<string, unknown>;
    if (Array.isArray(o.errors)) {
      const parts = o.errors.map((e: unknown) => {
        if (e && typeof e === 'object') {
          const x = e as Record<string, unknown>;
          return String(x.msg ?? x.message ?? JSON.stringify(e));
        }
        return String(e);
      });
      const joined = parts.filter(Boolean).join(', ');
      if (joined) return joined;
    }
    if (o.errors && typeof o.errors === 'object' && !Array.isArray(o.errors)) {
      const entries = Object.entries(o.errors as Record<string, unknown>).map(
        ([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`
      );
      if (entries.length) return entries.join('; ');
    }
    if (typeof o.message === 'string' && o.message.trim()) return o.message.trim();
    if (o.message && typeof o.message === 'object') {
      return canSeeTechnicalErrors()
        ? JSON.stringify(o.message)
        : PUBLIC_NETWORK_ERROR;
    }
    if (typeof o.error === 'string' && o.error.trim()) {
      const err = o.error.trim();
      if (/^not\s*found$/i.test(err) || status === 404) {
        return (
          'სერვერმა ვერ იპოვა ეს ფუნქცია (404). ' +
          'ჩვეულებრივ ეს ნიშნავს, რომ API ჯერ არ არის განახლებული Render-ზე (vrgeorgia-api), ' +
          'ან გვერდი ძველ ქეშს იყენებს — განაახლე გვერდი (Ctrl+F5) და სცადე ხელახლა.'
        );
      }
      return err;
    }
  }
  if (status === 404) {
    return (
      'სერვერმა ვერ იპოვა ეს ფუნქცია (404). ' +
      'შეამოწმე Render → vrgeorgia-api დეპლოი და განაახლე გვერდი (Ctrl+F5).'
    );
  }
  const trimmed = rawText?.trim();
  if (trimmed && trimmed !== '{}') {
    if (canSeeTechnicalErrors() || (trimmed.length < 280 && !trimmed.includes('<'))) {
      return trimmed.slice(0, 500);
    }
    return PUBLIC_NETWORK_ERROR;
  }
  if (canSeeTechnicalErrors()) {
    return `HTTP ${status} — სერვერმა ცარიელი ან გაურკვეველი პასუხი დააბრუნა. შეამოწმეთ backend ლოგი და Cloudinary/MongoDB კონფიგურაცია.`;
  }
  return PUBLIC_NETWORK_ERROR;
}

function isBrowserOnProductionSite(): boolean {
  if (typeof window === 'undefined') return false;
  return isProductionHostname(window.location.hostname);
}

function formatNetworkError(base: string, init: RequestInit): string {
  if (!canSeeTechnicalErrors()) {
    return PUBLIC_NETWORK_ERROR;
  }

  const isLocalBase =
    base.includes('localhost') ||
    base.includes('127.0.0.1') ||
    /^https?:\/\/[^/]+:5000\b/i.test(base);
  const isUpload = init.body instanceof FormData;

  // პროდაქშენ საიტზე არასდროს ვაჩვენებთ „გაუშვით npm run dev“ — ეს მხოლოდ ლოკალური დეველოპმენტისთვისაა
  if (isLocalBase && !isBrowserOnProductionSite()) {
    return `სერვერთან კავშირი ვერ მოხერხდა (${base}). გაუშვით backend: cd backend && npm run dev`;
  }
  if (isUpload) {
    return (
      `სერვერთან კავშირი ვერ მოხერხდა (${base}). ` +
      'შესაძლო მიზეზები: API დროებით გამორთულია (Render), მოთხოვნა ძალიან დიდია (ბევრი ფოტო), ან დრო ამოიწურა. ' +
      'სცადეთ ხელახლა 1–2 წუთში, შეამცირეთ ფოტოების რაოდენობა/ზომა, ან შეამოწმეთ Render → vrgeorgia-api → Logs/Metrics.'
    );
  }
  return (
    `სერვერთან კავშირი ვერ მოხერხდა (${base}). ` +
    'სცადეთ გვერდის განახლება; თუ არ გამოსწორდა — შეამოწმეთ Render-ზე API სერვისი (vrgeorgia-api).'
  );
}

/** ტრანსპორტის დონის ჩავარდნა (კავშირი გაწყდა / დრო ამოიწურა) — გამეორება აზრიანია */
class ApiNetworkError extends Error {
  readonly transport = true;
  readonly timedOut: boolean;
  constructor(message: string, timedOut = false) {
    super(message);
    this.name = 'ApiNetworkError';
    this.timedOut = timedOut;
  }
}

/** სერვერის HTTP პასუხი შეცდომით — `status` გვეუბნება გამეორება აზრი აქვს თუ არა */
export class ApiHttpError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
  }
}

/**
 * გამეორება აზრიანია? — კავშირის ჩავარდნა, ან Render-ის დროებითი 502/503/504.
 * ვალიდაციის/უფლების შეცდომა (4xx) გამეორებით არ გამოსწორდება.
 */
export function isRetriableApiError(err: unknown): boolean {
  if (err instanceof ApiNetworkError) return true;
  if (err instanceof ApiHttpError) return err.status === 429 || err.status >= 500;
  return false;
}

type RequestOptions = RequestInit & { timeoutMs?: number };

async function request<T>(path: string, init: RequestOptions = {}): Promise<T> {
  const token = getToken();
  const { timeoutMs: timeoutOverride, ...fetchInit } = init;
  const headers = new Headers(fetchInit.headers);
  if (!headers.has('Content-Type') && !(fetchInit.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) headers.set('Authorization', `Bearer ${token}`);

  let res: Response;
  const controller = new AbortController();
  // ფაილების ატვირთვა Render-ზე ნელია (sharp + Cloudinary პაკეტზე) — ადრეული abort
  // ნიშნავს დაკარგულ სამუშაოს, ამიტომ ლიმიტი 5 წუთია (backend requestTimeout-ის ტოლი).
  const timeoutMs =
    timeoutOverride ??
    (fetchInit.body instanceof FormData ? 300_000 : 45_000);
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    res = await fetch(`${getApiBase()}${path}`, {
      ...fetchInit,
      headers,
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      const baseMsg = formatNetworkError(getApiBase(), fetchInit);
      throw new ApiNetworkError(
        canSeeTechnicalErrors()
          ? `${baseMsg} (დრო ამოიწურა — სცადეთ ხელახლა 1–2 წუთში)`
          : PUBLIC_NETWORK_ERROR,
        true
      );
    }
    throw new ApiNetworkError(formatNetworkError(getApiBase(), fetchInit));
  } finally {
    clearTimeout(timeoutId);
  }

  if (!res.ok) {
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    // არასწორი ტოკენი + user კვლავ localStorage-ში = „ზომბი“ სესია; login/register-ის 401 არ ვარტავთ
    if (
      res.status === 401 &&
      typeof window !== 'undefined' &&
      !path.includes('/api/auth/login') &&
      !path.includes('/api/auth/register')
    ) {
      window.dispatchEvent(new CustomEvent('vr-auth-unauthorized'));
    }
    throw new ApiHttpError(formatApiErrorBody(json, text, res.status), res.status);
  }

  const raw = await res.text();
  if (!raw?.trim()) {
    throw new Error(
      canSeeTechnicalErrors()
        ? 'სერვერმა ცარიელი პასუხი დააბრუნა'
        : PUBLIC_NETWORK_ERROR
    );
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(
      canSeeTechnicalErrors()
        ? 'სერვერმა არა-JSON პასუხი დააბრუნა'
        : PUBLIC_NETWORK_ERROR
    );
  }
}

export async function register(body: RegisterBody) {
  // რეგისტრაცია ელოდება ადმინის დამტკიცებას — სერვერი აბრუნებს { pending, message }
  return request<{ pending?: boolean; message?: string; token?: string; user?: User }>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export async function login(body: LoginBody) {
  return request<{ token: string; user: User }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export type PropertyQuery = {
  q?: string;
  minPrice?: string;
  maxPrice?: string;
  priceCurrency?: string;
  priceType?: string;
  city?: string;
  region?: string;
  tbilisiDistrict?: string;
  tbilisiSubdistricts?: string[];
  type?: string[]; // მრავალი კატეგორიის არჩევა
  dealType?: string[];
  has3d?: string;
  hasPhotos?: string;
  minSqm?: string;
  maxSqm?: string;
  minConstructionYear?: string;
  maxConstructionYear?: string;
  minRenovationYear?: string;
  maxRenovationYear?: string;
  rooms?: string[];
  bedrooms?: string[];
  amenities?: string[]; // კომფორტი და კომუნიკაციები
  buildingProject?: string[];
  renovationStatus?: string[];
  buildingStatus?: string[];
  landStatus?: string[];
  balconies?: string[];
  sort?: string;
  propertyId?: string;
  lang?: string;
  page?: number;
  limit?: number;
  includeTypeCounts?: boolean | string;
  /** `map`: slim payload for markers / map side list (no description, ≤8 photos). */
  view?: 'map';
  brokerListingMode?: string;
  /** ადმინის პროფილი / სია: მხოლოდ აპინული (`1`/`true`) ან არააპინული */
  pinned?: string | boolean;
  userId?: string;
};

/** ადმინი — მთავარზე აპინვა / აპინვის მოხსნა */
export async function setPropertyPinned(id: string, pinned: boolean) {
  return request<Property>(`/api/admin/properties/${encodeURIComponent(id)}/pin`, {
    method: 'PUT',
    body: JSON.stringify({ pinned }),
  });
}

export async function listProperties(query: PropertyQuery) {
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    if ((k === 'tbilisiSubdistricts' || k === 'type' || k === 'dealType' || k === 'amenities' || k === 'buildingProject' || k === 'renovationStatus' || k === 'buildingStatus' || k === 'landStatus' || k === 'balconies' || k === 'rooms' || k === 'bedrooms') && Array.isArray(v)) {
      params[k] = JSON.stringify(v);
    } else {
      params[k] = String(v);
    }
  }
  const qs = new URLSearchParams(params).toString();
  return request<{
    properties: Property[];
    total: number;
    page: number;
    totalPages: number;
    limit: number;
    typeCounts?: Record<string, number>;
  }>(`/api/properties${qs ? `?${qs}` : ''}`);
}

export async function getProperty(
  id: string,
  lang?: string,
  opts?: { shareToken?: string }
) {
  const params = new URLSearchParams();
  if (lang) params.set('lang', lang);
  if (opts?.shareToken) params.set('t', opts.shareToken);
  const q = params.toString();
  return request<{ property: Property }>(`/api/properties/${id}${q ? `?${q}` : ''}`);
}

export type PhotoUploadFailure = { name: string; message: string };

/**
 * იდემპოტენტური მოთხოვნის გამეორება ქსელის/სერვერის დროებით ჩავარდნაზე.
 * Render-ის ინსტანსის გაღვიძება ან proxy-ს გაწყვეტილი keep-alive კავშირი
 * მთელ ატვირთვას არ უნდა აგდებდეს.
 */
async function withApiRetry<T>(
  run: () => Promise<T>,
  maxAttempts: number,
  baseDelayMs = 2000
): Promise<T> {
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await run();
    } catch (err) {
      lastErr = err;
      if (attempt === maxAttempts || !isRetriableApiError(err)) break;
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs * attempt));
    }
  }
  throw lastErr;
}

/**
 * ობიექტის შექმნა. `form`-ში `clientRequestId` იდემპოტენტობის გასაღებია — იმავე
 * გასაღებით განმეორებითი მოთხოვნა ახალ ობიექტს არ ქმნის, არსებულს აბრუნებს
 * (`resumed: true`), ამიტომ ჩავარდნილი ატვირთვის ხელახლა დაჭერა დუბლიკატს არ იწვევს.
 */
export async function createProperty(form: FormData) {
  // clientRequestId-ის გარეშე გამეორება დუბლიკატს შექმნიდა — მაშინ ერთი ცდაა
  const idempotent = Boolean(String(form.get('clientRequestId') ?? '').trim());
  return withApiRetry(
    () =>
      request<{
        property: Property;
        resumed?: boolean;
        resumeReason?: string;
        photoFailures?: PhotoUploadFailure[];
      }>('/api/properties', {
        method: 'POST',
        body: form,
      }),
    idempotent ? 4 : 1
  );
}

export async function getPropertyForEdit(id: string) {
  return request<{ property: Property & { hasEditDraft?: boolean } }>(`/api/properties/${id}/for-edit`);
}

export async function discardPropertyEditDraft(id: string) {
  return request<{ ok: boolean }>(`/api/properties/${id}/draft`, { method: 'DELETE' });
}

export async function getMyProperties(query?: PropertyQuery) {
  const params = new URLSearchParams();
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
      const arrayKeys = new Set([
        'tbilisiSubdistricts',
        'type',
        'dealType',
        'amenities',
        'buildingProject',
        'renovationStatus',
        'buildingStatus',
        'landStatus',
        'balconies',
        'rooms',
        'bedrooms',
      ]);
      if (arrayKeys.has(k) && Array.isArray(v)) {
        params.set(k, JSON.stringify(v));
      } else {
        params.set(k, String(v));
      }
    }
  }
  const qs = params.toString();
  return request<{ properties: Property[]; total: number; totalAll: number }>(
    `/api/properties/user/my${qs ? `?${qs}` : ''}`
  );
}

export async function updateProperty(
  id: string,
  data: Partial<Property> & {
    brokerListingMode?:
      | 'public'
      | 'unlisted'
      | 'private'
      | 'sold'
      | 'sold_listed'
      | 'sold_unlisted';
    draft?: boolean;
  },
  opts?: { draft?: boolean }
) {
  const payload = opts?.draft ? { ...data, draft: true } : data;
  // PUT იდემპოტენტურია — გაწყვეტილი კავშირის შემდეგ გამეორება უსაფრთხოა
  return withApiRetry(
    () =>
      request<{ property: Property }>(`/api/properties/${id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
        // ფინალური შენახვა შეიძლება უფრო დიდხანს გაგრძელდეს (Render cold start / DB)
        timeoutMs: opts?.draft ? 60_000 : 120_000,
      }),
    opts?.draft ? 1 : 3
  );
}

export async function addPropertyPhotos(
  id: string,
  files: File[],
  panoramaFlags?: boolean[],
  opts?: { draft?: boolean; batchRequestId?: string }
) {
  const form = new FormData();
  for (const f of files) form.append('photos', f);
  if (panoramaFlags?.length) {
    form.append('panoramaFlags', JSON.stringify(panoramaFlags));
  }
  // იდემპოტენტობა: თუ პასუხი გზაში დაიკარგა და პაკეტი გამეორდა, სერვერი ფოტოებს
  // მეორედ არ დაამატებს (დუბლიკატების გარეშე უსაფრთხო retry).
  if (opts?.batchRequestId) {
    form.append('batchRequestId', opts.batchRequestId);
  }
  const q = opts?.draft ? '?draft=1' : '';
  return request<{
    photos: string[];
    panoramaPhotos?: string[];
    photoFailures?: PhotoUploadFailure[];
    replayed?: boolean;
  }>(`/api/properties/${id}/photos${q}`, {
    method: 'POST',
    body: form,
  });
}

export async function deleteProperty(id: string) {
  return request<{ ok: boolean }>(`/api/properties/${id}`, {
    method: 'DELETE'
  });
}

// Profile APIs
export async function getMe() {
  return request<{ user: User }>('/api/auth/me', { timeoutMs: 8_000 });
}

/** sliding session — ვადის გასვლამდე ახალი ტოკენი, რომ სესია სამუშაოს შუაში არ გაწყდეს */
export async function refreshSession() {
  return request<{ token: string; user: User }>('/api/auth/refresh', {
    method: 'POST',
    timeoutMs: 20_000,
  });
}

export async function updateProfile(data: { phone?: string; name?: string; email?: string }) {
  return request<{ user: User }>('/api/auth/profile', {
    method: 'PUT',
    body: JSON.stringify(data)
  });
}

export async function changePassword(data: { currentPassword: string; newPassword: string }) {
  return request<{ ok: boolean; message?: string }>('/api/auth/password', {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function uploadAvatar(file: File) {
  const form = new FormData();
  form.append('avatar', file);
  return request<{ user: User }>('/api/auth/avatar', {
    method: 'POST',
    body: form
  });
}

/** Homepage Design Mode — public layout (ყველა ვიზიტორი) */
export async function getHomeDesignLayout() {
  return request<{ layout: unknown | null; updatedAt: string | null }>(
    '/api/content/home-design',
    { timeoutMs: 30_000 }
  );
}

export type HomeDesignPresetMeta = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  layout?: unknown;
};

/** Homepage Design Mode — ადმინის შენახვა (MongoDB) */
export async function saveHomeDesignLayout(layout: unknown) {
  return request<{
    layout: unknown | null;
    presets?: HomeDesignPresetMeta[];
    updatedAt: string | null;
    maxPresets?: number;
  }>('/api/admin/content/home-design', {
    method: 'PUT',
    body: JSON.stringify({ layout }),
    timeoutMs: 90_000,
  });
}

export async function listHomeDesignPresets() {
  return request<{ presets: HomeDesignPresetMeta[]; maxPresets: number }>(
    '/api/admin/content/home-design/presets',
    { timeoutMs: 30_000 }
  );
}

export async function createHomeDesignPreset(name: string, layout: unknown) {
  return request<{
    preset: HomeDesignPresetMeta;
    presets: HomeDesignPresetMeta[];
    maxPresets: number;
  }>('/api/admin/content/home-design/presets', {
    method: 'POST',
    body: JSON.stringify({ name, layout }),
    timeoutMs: 90_000,
  });
}

export async function updateHomeDesignPreset(
  id: string,
  patch: { name?: string; layout?: unknown }
) {
  return request<{
    preset: HomeDesignPresetMeta;
    presets: HomeDesignPresetMeta[];
    maxPresets: number;
  }>(`/api/admin/content/home-design/presets/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
    timeoutMs: 90_000,
  });
}

export async function deleteHomeDesignPreset(id: string) {
  return request<{ presets: HomeDesignPresetMeta[]; maxPresets: number }>(
    `/api/admin/content/home-design/presets/${encodeURIComponent(id)}`,
    { method: 'DELETE', timeoutMs: 30_000 }
  );
}

/** Design Mode მედია → Cloudinary */
export async function uploadHomeDesignMediaFile(file: File) {
  const form = new FormData();
  form.append('file', file);
  return request<{
    url: string;
    kind: 'image' | 'gif' | 'video';
    resourceType?: string;
    publicId?: string | null;
  }>('/api/admin/content/home-design/media', {
    method: 'POST',
    body: form,
    timeoutMs: 180_000,
  });
}

/** მომსახურების ფოტო → Cloudinary */
export async function uploadServicesMediaFile(file: File) {
  const form = new FormData();
  form.append('file', file);
  return request<{
    url: string;
    kind?: 'image' | 'video';
    publicId?: string | null;
  }>('/api/admin/content/services/media', {
    method: 'POST',
    body: form,
    timeoutMs: 1_800_000,
  });
}

/** Tenor/Giphy page → direct CDN GIF/video URL */
export async function resolveExternalMediaUrl(url: string) {
  return request<{
    url: string;
    kind?: 'image' | 'gif' | 'video';
    resolved?: boolean;
  }>('/api/content/resolve-media', {
    method: 'POST',
    body: JSON.stringify({ url }),
    timeoutMs: 20_000,
  });
}

/** საიტის ლოგო → Cloudinary */
export async function uploadBrandingLogoFile(file: File) {
  const form = new FormData();
  form.append('file', file);
  return request<{
    url: string;
    publicId?: string | null;
    format?: string | null;
  }>('/api/admin/content/branding/media', {
    method: 'POST',
    body: form,
    timeoutMs: 180_000,
  });
}

export async function saveSiteBranding(payload: { logoUrl: string }) {
  return request<{ logoUrl: string; updatedAt?: string | null }>(
    '/api/admin/content/branding',
    {
      method: 'PUT',
      body: JSON.stringify(payload),
      timeoutMs: 30_000,
    }
  );
}

export type AgentRequestResult = {
  propertyId?: string | null;
  numericId?: number | null;
  title: string;
  summary: string;
  city?: string;
  district?: string;
  rooms?: number | null;
  price?: number | null;
  priceCurrency?: string;
  dealType?: string;
  type?: string;
  photo?: string;
  source?: string;
  sourceUrl?: string;
};

export type AgentRequestComment = {
  id: string;
  authorUserId?: string;
  authorName?: string;
  authorRole?: string;
  body: string;
  sold?: boolean;
  soldAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type AgentRequestItem = {
  id: string;
  agentUserId?: string;
  agentName?: string;
  agentEmail?: string;
  prompt: string;
  requestNumber?: number | null;
  status: 'pending' | 'processing' | 'done' | 'failed' | 'sold';
  paused?: boolean;
  isPublic?: boolean;
  isOwner?: boolean;
  sold?: boolean;
  soldAt?: string | null;
  parsedFilters?: {
    rooms?: number | null;
    district?: string;
    city?: string;
    propertyType?: string;
    dealType?: string;
  };
  results: AgentRequestResult[];
  resultCount: number;
  comments?: AgentRequestComment[];
  botMessage: string;
  errorMessage?: string;
  unread?: boolean;
  createdAt?: string;
  processedAt?: string | null;
};

export type AgentRequestPrefs = {
  notifyTime1: string;
  notifyTime2: string;
  contacts: {
    whatsapp: string;
    facebook: string;
    viber: string;
    telegram: string;
    other: string;
  };
};

export async function listAgentRequests() {
  return request<{ requests: AgentRequestItem[] }>('/api/agent-requests');
}

export async function listPublicAgentRequests() {
  return request<{ requests: AgentRequestItem[] }>('/api/agent-requests/public');
}

export async function setAgentRequestVisibility(id: string, isPublic: boolean) {
  return request<{ request: AgentRequestItem }>(`/api/agent-requests/${id}/visibility`, {
    method: 'POST',
    body: JSON.stringify({ isPublic }),
  });
}

export async function createAgentRequests(prompts: string[]) {
  return request<{ request: AgentRequestItem; requests: AgentRequestItem[] }>(
    '/api/agent-requests',
    {
      method: 'POST',
      body: JSON.stringify({ prompts }),
    }
  );
}

export async function markAgentRequestRead(id: string) {
  return request<{ request: AgentRequestItem }>(`/api/agent-requests/${id}/read`, {
    method: 'POST',
  });
}

export async function addAgentRequestComment(id: string, body: string) {
  return request<{ request: AgentRequestItem }>(`/api/agent-requests/${id}/comments`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  });
}

export async function pauseAgentRequest(id: string) {
  return request<{ request: AgentRequestItem }>(`/api/agent-requests/${id}/pause`, {
    method: 'POST',
  });
}

export async function resumeAgentRequest(id: string) {
  return request<{ request: AgentRequestItem }>(`/api/agent-requests/${id}/resume`, {
    method: 'POST',
  });
}

export async function deleteAgentRequest(id: string) {
  return request<{ ok: boolean; id: string }>(`/api/agent-requests/${id}`, {
    method: 'DELETE',
  });
}

export async function getAgentRequestPrefs() {
  return request<{ prefs: AgentRequestPrefs }>('/api/agent-requests/prefs');
}

export async function saveAgentRequestPrefs(prefs: AgentRequestPrefs) {
  return request<{ prefs: AgentRequestPrefs }>('/api/agent-requests/prefs', {
    method: 'PUT',
    body: JSON.stringify(prefs),
  });
}
// ========== SEARCHER (მაძებარი) ==========

export type SearcherAgentRow = {
  agentId: string;
  userId: string;
  name: string;
  email: string;
  phone?: string;
  photo?: string;
  company?: string;
  pendingCount: number;
  totalCount: number;
  notifyTime1?: string;
  notifyTime2?: string;
  contacts?: AgentRequestPrefs['contacts'];
  prefsFilled?: boolean;
};

export async function listSearcherAgents() {
  return request<{ agents: SearcherAgentRow[] }>('/api/searcher/agents');
}

export async function listSearcherAgentRequests(agentUserId: string) {
  return request<{
    agent: SearcherAgentRow;
    requests: AgentRequestItem[];
  }>(`/api/searcher/agents/${agentUserId}/requests`);
}

export async function addSearcherRequestComment(requestId: string, body: string) {
  return request<{ request: AgentRequestItem }>(
    `/api/searcher/requests/${requestId}/comments`,
    {
      method: 'POST',
      body: JSON.stringify({ body }),
    }
  );
}

export async function updateSearcherRequestComment(
  requestId: string,
  commentId: string,
  body: string
) {
  return request<{ request: AgentRequestItem }>(
    `/api/searcher/requests/${requestId}/comments/${commentId}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ body }),
    }
  );
}

export async function deleteSearcherRequestComment(
  requestId: string,
  commentId: string
) {
  return request<{ request: AgentRequestItem }>(
    `/api/searcher/requests/${requestId}/comments/${commentId}`,
    {
      method: 'DELETE',
    }
  );
}
// ========== FAVORITES ==========

export async function getFavorites() {
  return request<{ favorites: Property[] }>('/api/auth/favorites');
}

export async function addToFavorites(propertyId: string) {
  return request<{ favorites: string[]; message: string }>(`/api/auth/favorites/${propertyId}`, {
    method: 'POST'
  });
}

export async function removeFromFavorites(propertyId: string) {
  return request<{ favorites: string[]; message: string }>(`/api/auth/favorites/${propertyId}`, {
    method: 'DELETE'
  });
}
// ========== AGENTS ==========

export interface Agent {
  _id: string;
  user: string;
  name: string;
  phone: string;
  email: string;
  photo: string;
  bio: {
    ka: string;
    en: string;
    ru: string;
    tr: string;
    az: string;
  };
  company: string;
  license: string;
  experience: number;
  specializations: string[];
  areas: string[];
  languages: string[];
  avgRating: number;
  totalReviews: number;
  verified: boolean;
  active: boolean;
  createdAt: string;
}

export interface AgentReview {
  _id: string;
  user: { _id: string; username?: string };
  score: number;
  review: string;
  createdAt: string;
}

export async function getAgents(params?: { city?: string; specialization?: string; minRating?: number; page?: number }) {
  const qs = params ? '?' + new URLSearchParams(
    Object.entries(params)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, String(v)])
  ).toString() : '';
  return request<{ agents: Agent[]; total: number; page: number; totalPages: number }>(`/api/agents${qs}`);
}

export async function getAgent(id: string) {
  return request<Agent>(`/api/agents/${id}`);
}

export type AgentPropertiesQuery = PropertyQuery & {
  page?: number;
  limit?: number;
  adminView?: boolean | string;
  listingVisibility?: string;
};

export async function getAgentProperties(agentId: string, query: AgentPropertiesQuery = {}) {
  const { page = 1, limit, ...rest } = query;
  const params: Record<string, string> = { page: String(page) };
  if (limit !== undefined) params.limit = String(limit);

  for (const [k, v] of Object.entries(rest)) {
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    if (
      (k === 'tbilisiSubdistricts' ||
        k === 'type' ||
        k === 'dealType' ||
        k === 'amenities' ||
        k === 'buildingProject' ||
        k === 'renovationStatus' ||
        k === 'buildingStatus' ||
        k === 'landStatus' ||
        k === 'balconies' ||
        k === 'rooms' ||
        k === 'bedrooms') &&
      Array.isArray(v)
    ) {
      params[k] = JSON.stringify(v);
    } else {
      params[k] = String(v);
    }
  }

  const qs = new URLSearchParams(params).toString();
  return request<{
    properties: Property[];
    total: number;
    page: number;
    totalPages: number;
    adminView?: boolean;
    visibilityCounts?: {
      all: number;
      public: number;
      unlisted: number;
      private: number;
      sold: number;
    };
  }>(`/api/agents/${agentId}/properties?${qs}`);
}

export async function getAgentReviews(agentId: string) {
  return request<AgentReview[]>(`/api/agents/${agentId}/reviews`);
}

export async function addAgentReview(agentId: string, score: number, review?: string) {
  return request<{ avgRating: number; totalReviews: number }>(`/api/agents/${agentId}/review`, {
    method: 'POST',
    body: JSON.stringify({ score, review })
  });
}
// ========== MESSAGES ==========

export interface Message {
  _id: string;
  sender: { _id: string; email: string; username?: string; avatar?: string } | string;
  receiver: { _id: string; email: string; username?: string; avatar?: string } | string;
  content: string;
  property?: { _id: string; title: string; photos?: string[] };
  read: boolean;
  readAt?: string;
  createdAt: string;
}

export interface Conversation {
  user: { _id: string; email: string; username?: string; avatar?: string; phone?: string };
  lastMessage: {
    content: string;
    createdAt: string;
    isFromMe: boolean;
    property?: { _id: string; title: string; photos?: string[] };
  };
  unreadCount: number;
}

export async function getConversations() {
  return request<Conversation[]>('/api/messages/conversations');
}

export async function getMessages(userId: string, page = 1) {
  return request<Message[]>(`/api/messages/with/${userId}?page=${page}`);
}

export async function sendMessage(receiverId: string, content: string, propertyId?: string) {
  return request<Message>('/api/messages/send', {
    method: 'POST',
    body: JSON.stringify({ receiverId, content, propertyId })
  });
}

export async function getUnreadCount() {
  return request<{ count: number }>('/api/messages/unread-count');
}
export async function contactPropertyOwner(propertyId: string, content: string) {
  return request<{ ok: boolean; message: Message }>(`/api/messages/contact-owner/${propertyId}`, {
    method: 'POST',
    body: JSON.stringify({ content })
  });
}
