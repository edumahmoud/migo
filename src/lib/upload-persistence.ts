/**
 * Keeps an unfinished upload alive across the app going to the background.
 *
 * The transfer itself is TUS (chunked, resumable) and already survives a pause. What it did not
 * survive was the page being unloaded or frozen: the task lived in memory with its File, so leaving
 * the app for a while and coming back could lose a 248 MB upload and start it again from zero.
 *
 * So the task is written to IndexedDB - the File itself, which IndexedDB stores as a Blob, plus the
 * TUS URL and how many bytes the server already has. When the app comes back, the task is restored
 * and resumed from that offset instead of from the beginning.
 *
 * What this cannot do, and no web app can: keep sending while the page is frozen or closed. A browser
 * stops the page's JavaScript when the user leaves, so the upload pauses there and continues when they
 * return. Continuing while the app is in the background needs a native foreground service.
 */

const DB_NAME = 'attendo-uploads';
const DB_VERSION = 1;
const STORE = 'video-tasks';

export type PersistedUpload = {
  id: string;
  subjectId: string;
  lessonId?: string;
  title: string;
  description: string;
  file: Blob;
  fileName: string;
  fileType: string;
  tusUrl?: string;
  uploadOffset: number;
  storagePath?: string;
  savedAt: number;
};

const hasIdb = () => typeof indexedDB !== 'undefined';

const openDb = (): Promise<IDBDatabase | null> =>
  new Promise((resolve) => {
    if (!hasIdb()) return resolve(null);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });

const withStore = async (mode: IDBTransactionMode, fn: (store: IDBObjectStore) => void): Promise<void> => {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, mode);
    fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
  db.close();
};

/** Remember an upload that has not finished, so it can be resumed later. */
export async function saveUpload(task: PersistedUpload): Promise<void> {
  await withStore('readwrite', (store) => store.put(task));
}

/** Forget an upload that finished, failed or was cancelled. */
export async function forgetUpload(id: string): Promise<void> {
  await withStore('readwrite', (store) => store.delete(id));
}

/** Every unfinished upload, newest first. */
export async function loadUploads(): Promise<PersistedUpload[]> {
  const db = await openDb();
  if (!db) return [];
  const rows = await new Promise<PersistedUpload[]>((resolve) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve((req.result ?? []) as PersistedUpload[]);
    req.onerror = () => resolve([]);
  });
  db.close();
  return rows.sort((a, b) => b.savedAt - a.savedAt);
}

/** The File back from the stored Blob, so the upload loop can read it again. */
export function toFile(row: PersistedUpload): File {
  return new File([row.file], row.fileName, { type: row.fileType || 'application/octet-stream' });
}

/** Bytes per second and the time left, from two samples of the same transfer. */
export function rateAndEta(
  previous: { bytes: number; at: number } | null,
  bytes: number,
  at: number,
  totalBytes: number,
): { bytesPerSecond: number; etaSeconds: number | null } {
  if (!previous || at <= previous.at) return { bytesPerSecond: 0, etaSeconds: null };
  const deltaBytes = bytes - previous.bytes;
  const deltaSeconds = (at - previous.at) / 1000;
  if (deltaBytes <= 0 || deltaSeconds <= 0) return { bytesPerSecond: 0, etaSeconds: null };
  const bytesPerSecond = deltaBytes / deltaSeconds;
  const remaining = Math.max(0, totalBytes - bytes);
  return { bytesPerSecond, etaSeconds: bytesPerSecond > 0 ? Math.round(remaining / bytesPerSecond) : null };
}
