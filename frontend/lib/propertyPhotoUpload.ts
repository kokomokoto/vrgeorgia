import { addPropertyPhotos, isRetriableApiError } from './api';
import { compressPhotoForUpload } from './clientPhotoCompress';

/**
 * ერთ მოთხოვნაში ატვირთული ფოტოების რაოდენობა.
 *
 * Render-ის proxy პასუხამდე კავშირს წყვეტს, თუ sharp დიდხანს დუმს, და API-ს
 * მეხსიერება (~1.3 GB უქმად) მეორე ფოტოს დეკოდირებაზე პროცესს აგდებს.
 * ერთი ფოტო = მოკლე მოთხოვნა და ერთი ბუფერი. იდემპოტენტური batchRequestId
 * გამეორებაზე დუბლიკატს არ ქმნის.
 */
export const PROPERTY_PHOTO_BATCH_SIZE = 1;

const BATCH_PAUSE_MS = 400;

/**
 * ერთი ფოტოს ცდები. Render-ის restart დაახლოებით წუთია — 2 წამიანი პაუზები
 * ამოიწურებოდა სანამ API დაბრუნდებოდა და აგენტი წითელ შეცდომას ხედავდა.
 * 4s, 8s, … 28s ≈ 2 წუთი, იგივე ობიექტზე გაგრძელებით.
 */
const BATCH_MAX_ATTEMPTS = 8;
const BATCH_RETRY_BASE_MS = 4000;

/** უნიკალური გასაღები პაკეტზე — სერვერი გამეორებაზე ფოტოებს არ დაადუბლირებს */
function newBatchRequestId(): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `${Date.now().toString(36)}-${rand}`;
}

export type PhotoUploadProgress = {
  uploaded: number;
  total: number;
  batchIndex: number;
  batchCount: number;
  phase?: 'preparing' | 'uploading';
  /** მიმდინარე პაკეტის გამეორების ნომერი (1 = პირველი ცდა) */
  attempt?: number;
};

/** ატვირთვის ერთეული — id საშუალებას გვაძლევს გამეორებაზე უკვე ატვირთული გამოვტოვოთ */
export type PhotoUploadItem = {
  id: string;
  file: File;
};

export type PhotoUploadResult = {
  photos: string[];
  panoramaPhotos?: string[];
  /** ამ გაშვებაზე წარმატებით ატვირთული ერთეულების id-ები */
  uploadedIds: string[];
  /** სერვერმა უარი თქვა ამ ფაილებზე (დანარჩენი მაინც აიტვირთა) */
  failures: { name: string; message: string }[];
};

function pause(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetriableUploadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  // ვალიდაციის/უფლებების შეცდომა გამეორებით არ გამოსწორდება
  if (/Forbidden|Not found|ძალიან დიდია|არასწორი ფაილის ველი|ძალიან ბევრი ფოტო/i.test(msg)) {
    return false;
  }
  // ქსელი/დრო/5xx — ვიმეორებთ; დანარჩენ 4xx-ს აზრი არ აქვს
  return isRetriableApiError(err);
}

/**
 * ფოტოები პაკეტებად ატვირთავს არსებულ ობიექტზე (თანმიმდევრობა ინარჩუნებს).
 * ჩვეულებრივი ფოტოები ჯერ ბრაუზერში იკუმშება (~0.5 MB).
 *
 * `skipIds` — უკვე ატვირთული ერთეულები (ჩავარდნილი ატვირთვის გაგრძელებისთვის):
 * გამეორებაზე იმავე ფოტოს მეორედ არ ვგზავნით.
 */
export async function uploadPropertyPhotosInBatches(
  propertyId: string,
  items: PhotoUploadItem[],
  panoramaFlags: boolean[],
  onProgress?: (progress: PhotoUploadProgress) => void,
  opts?: { draft?: boolean; skipIds?: Set<string>; onBatchUploaded?: (ids: string[]) => void }
): Promise<PhotoUploadResult> {
  const skipIds = opts?.skipIds;
  const pending = items
    .map((item, index) => ({ item, isPanorama: Boolean(panoramaFlags[index]) }))
    .filter(({ item }) => !skipIds?.has(item.id));

  if (pending.length === 0) {
    return { photos: [], panoramaPhotos: [], uploadedIds: [], failures: [] };
  }

  const batchCount = Math.ceil(pending.length / PROPERTY_PHOTO_BATCH_SIZE);

  onProgress?.({
    uploaded: 0,
    total: pending.length,
    batchIndex: 0,
    batchCount,
    phase: 'preparing',
  });

  // შეკუმშვა პაკეტების ციკლში ხდება, არა ყველა ფოტოზე წინასწარ — ასე პირველი
  // ფოტო რამდენიმე წამში სერვერზეა და ობიექტი უფოტოო არ რჩება.
  let last: { photos: string[]; panoramaPhotos?: string[] } = { photos: [] };
  const uploadedIds: string[] = [];
  const failures: { name: string; message: string }[] = [];

  for (let start = 0; start < pending.length; start += PROPERTY_PHOTO_BATCH_SIZE) {
    const batchIndex = Math.floor(start / PROPERTY_PHOTO_BATCH_SIZE);
    const batch = pending.slice(start, start + PROPERTY_PHOTO_BATCH_SIZE);

    onProgress?.({
      uploaded: start,
      total: pending.length,
      batchIndex,
      batchCount,
      phase: 'preparing',
    });

    const batchFiles: File[] = [];
    for (const entry of batch) {
      batchFiles.push(await compressPhotoForUpload(entry.item.file, entry.isPanorama));
    }
    const batchFlags = batch.map((entry) => entry.isPanorama);
    // ერთი გასაღები პაკეტის ყველა ცდაზე — გამეორება დუბლიკატს არ შექმნის
    const batchRequestId = newBatchRequestId();

    let lastError: unknown = null;
    let uploaded = false;

    for (let attempt = 1; attempt <= BATCH_MAX_ATTEMPTS; attempt++) {
      onProgress?.({
        uploaded: start,
        total: pending.length,
        batchIndex,
        batchCount,
        phase: 'uploading',
        attempt,
      });
      try {
        const res = await addPropertyPhotos(propertyId, batchFiles, batchFlags, {
          draft: opts?.draft,
          batchRequestId,
        });
        last = res;
        if (res.photoFailures?.length) failures.push(...res.photoFailures);
        const ids = batch.map((entry) => entry.item.id);
        uploadedIds.push(...ids);
        opts?.onBatchUploaded?.(ids);
        uploaded = true;
        break;
      } catch (err) {
        lastError = err;
        if (!isRetriableUploadError(err) || attempt === BATCH_MAX_ATTEMPTS) break;
        await pause(BATCH_RETRY_BASE_MS * attempt);
      }
    }

    if (!uploaded) throw lastError;

    onProgress?.({
      uploaded: Math.min(start + batch.length, pending.length),
      total: pending.length,
      batchIndex,
      batchCount,
      phase: 'uploading',
    });

    if (start + PROPERTY_PHOTO_BATCH_SIZE < pending.length) {
      await pause(BATCH_PAUSE_MS);
    }
  }

  return {
    photos: last.photos,
    panoramaPhotos: last.panoramaPhotos,
    uploadedIds,
    failures,
  };
}
