/**
 * The APK's native upload, from the web side.
 *
 * In a browser the video upload runs in the page (TUS, resumable). Inside the app that same page
 * is paused the moment the user leaves it, so the app exposes a native plugin instead: the file is
 * chosen with the phone's own picker and the transfer runs in an Android foreground service, with a
 * progress notification that keeps updating while the user is elsewhere.
 *
 * When the plugin is there it wins; when it is not, the browser path runs unchanged.
 */

export type NativeUploadPlugin = {
  pickAndUpload: (options: Record<string, unknown>) => Promise<{ id: string; name?: string; size?: number }>;
  cancel: (options: { id: string }) => Promise<void>;
  results: () => Promise<{ results: NativeUploadResult[] }>;
  clearResults: () => Promise<void>;
  addListener: (event: string, cb: (data: Record<string, unknown>) => void) => Promise<{ remove: () => void }> | { remove: () => void };
};

export type NativeUploadResult = {
  id: string;
  subjectId: string;
  lessonId: string;
  title: string;
  description: string;
  storagePath: string;
  videoUrl: string;
  videoType: string;
  videoSize: number;
};

export type NativeUploadProgress = {
  id: string;
  title?: string;
  progress: number;
  bytesUploaded: number;
  totalBytes: number;
  bytesPerSecond: number;
  etaSeconds: number | null;
};

type CapacitorGlobal = { Capacitor?: { Plugins?: Record<string, unknown>; isNativePlatform?: () => boolean } };

/** The plugin, when this page is running inside the app and the app build carries it. */
export function nativeUploadPlugin(): NativeUploadPlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as CapacitorGlobal).Capacitor;
  const plugin = cap?.Plugins?.BackgroundUpload as NativeUploadPlugin | undefined;
  if (!plugin || typeof plugin.pickAndUpload !== 'function') return null;
  return plugin;
}

export function nativeUploadAvailable(): boolean {
  return nativeUploadPlugin() !== null;
}

/** Opens the phone's picker and hands the transfer to the app. Null when the plugin is absent. */
export async function startNativeUpload(meta: {
  subjectId: string;
  lessonId: string;
  title: string;
  description: string;
  accessToken: string;
  supabaseUrl: string;
  userId: string;
}): Promise<{ id: string; name: string; size: number } | null> {
  const plugin = nativeUploadPlugin();
  if (!plugin) return null;
  const out = await plugin.pickAndUpload(meta);
  return { id: out.id, name: out.name ?? '', size: out.size ?? 0 };
}

export async function cancelNativeUpload(id: string): Promise<void> {
  const plugin = nativeUploadPlugin();
  if (!plugin) return;
  await plugin.cancel({ id });
}

/** Progress, completion and failure events from the app. Returns a function that unsubscribes. */
export function onNativeUpload(
  handlers: {
    progress?: (p: NativeUploadProgress) => void;
    done?: (r: NativeUploadResult) => void;
    failed?: (e: { id: string; error?: string }) => void;
    cancelled?: (e: { id: string }) => void;
  },
): () => void {
  const plugin = nativeUploadPlugin();
  if (!plugin) return () => {};
  const handles: Array<{ remove: () => void }> = [];
  const attach = (event: string, cb?: (data: Record<string, unknown>) => void) => {
    if (!cb) return;
    const maybe = plugin.addListener(event, cb);
    if (maybe && typeof (maybe as Promise<{ remove: () => void }>).then === 'function') {
      void (maybe as Promise<{ remove: () => void }>).then((h) => handles.push(h));
    } else {
      handles.push(maybe as { remove: () => void });
    }
  };
  attach('progress', handlers.progress as ((d: Record<string, unknown>) => void) | undefined);
  attach('done', handlers.done as ((d: Record<string, unknown>) => void) | undefined);
  attach('failed', handlers.failed as ((d: Record<string, unknown>) => void) | undefined);
  attach('cancelled', handlers.cancelled as ((d: Record<string, unknown>) => void) | undefined);
  return () => handles.forEach((h) => { try { h.remove(); } catch { /* already gone */ } });
}

/** Uploads that finished while the app was closed, waiting for their database row. */
export async function finishedNativeUploads(): Promise<NativeUploadResult[]> {
  const plugin = nativeUploadPlugin();
  if (!plugin) return [];
  try {
    const out = await plugin.results();
    return out?.results ?? [];
  } catch {
    return [];
  }
}

export async function clearNativeUploadResults(): Promise<void> {
  const plugin = nativeUploadPlugin();
  if (!plugin) return;
  try {
    await plugin.clearResults();
  } catch { /* nothing to clear */ }
}
