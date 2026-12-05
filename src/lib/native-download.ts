/**
 * Saving a generated file on the device.
 *
 * In a browser a blob + anchor download is enough. Inside the Android app
 * (Capacitor shell) the WebView has no download listener, so `a.download` and
 * blob URLs do nothing at all: the bytes have to go to the app through
 * `window.AttendoNative` (the same bridge receipts and the data export use).
 *
 * Everything here is a no-op fallback in a normal browser.
 */

export interface NativeFileBridge {
  saveFile?: (b64: string, name: string, mime: string) => boolean;
  shareFile?: (b64: string, name: string, mime: string) => boolean;
  saveFileResult?: (b64: string, name: string, mime: string) => string;
  shareFileResult?: (b64: string, name: string, mime: string) => string;
}

export type SaveResult = 'saved' | 'shared' | 'browser' | 'unsupported';

export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return !!cap?.isNativePlatform?.();
}

export function nativeBridge(): NativeFileBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { AttendoNative?: NativeFileBridge }).AttendoNative ?? null;
}

/** Base64 of the blob, in chunks so a large file cannot blow the argument limit. */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const readStatus = (raw: string): { ok?: boolean } => {
  try {
    return JSON.parse(raw) as { ok?: boolean };
  } catch {
    return {};
  }
};

/** Hands the bytes to the app: save first, then share. Null when the app has no bridge. */
export async function saveWithNativeBridge(
  blob: Blob,
  filename: string,
  mime: string,
): Promise<'saved' | 'shared' | null> {
  const bridge = nativeBridge();
  if (!bridge) return null;
  const canSave = typeof bridge.saveFileResult === 'function' || typeof bridge.saveFile === 'function';
  const canShare = typeof bridge.shareFileResult === 'function' || typeof bridge.shareFile === 'function';
  if (!canSave && !canShare) return null;

  const b64 = await blobToBase64(blob);

  if (typeof bridge.saveFileResult === 'function') {
    try {
      if (readStatus(bridge.saveFileResult(b64, filename, mime)).ok) return 'saved';
    } catch { /* fall through to the next route */ }
  }
  if (typeof bridge.saveFile === 'function') {
    try {
      if (bridge.saveFile(b64, filename, mime)) return 'saved';
    } catch { /* fall through */ }
  }
  if (typeof bridge.shareFileResult === 'function') {
    try {
      if (readStatus(bridge.shareFileResult(b64, filename, mime)).ok) return 'shared';
    } catch { /* fall through */ }
  }
  if (typeof bridge.shareFile === 'function') {
    try {
      if (bridge.shareFile(b64, filename, mime)) return 'shared';
    } catch { /* fall through */ }
  }
  return null;
}

/** The browser path: an anchor with a blob URL. */
export function saveInBrowser(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the browser time to start the download before the URL is revoked.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Saves a generated file wherever this is running: app bridge first, then the
 * Web Share API (some phones), then a plain browser download.
 */
export async function downloadFile(blob: Blob, filename: string, mime: string): Promise<SaveResult> {
  const viaBridge = await saveWithNativeBridge(blob, filename, mime);
  if (viaBridge) return viaBridge;

  const shareData = { files: [new File([blob], filename, { type: mime })] };
  const canShare = typeof navigator !== 'undefined' && typeof navigator.canShare === 'function'
    && typeof navigator.share === 'function' && navigator.canShare(shareData);
  if (canShare) {
    try {
      await navigator.share(shareData);
      return 'shared';
    } catch { /* the user dismissed the sheet — fall through to a download */ }
  }

  if (isNativeApp()) return 'unsupported';
  saveInBrowser(blob, filename);
  return 'browser';
}
