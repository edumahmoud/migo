/**
 * Saving a generated file on the device.
 *
 * In a browser a blob + anchor download is enough. Inside the Android app
 * (Capacitor shell) the WebView has no download listener, so `a.download` and
 * blob URLs do nothing at all: the bytes have to go to the app through the bridge
 * (the same bridge receipts and the data export use). Which channel carries them is
 * decided in native-bridge.ts.
 *
 * Everything here is a no-op fallback in a normal browser.
 */
import { callNative, hasNativeBridge, hasNativeListener, legacyNative } from '@/lib/native-bridge';

export interface NativeFileBridge {
  saveFile?: (b64: string, name: string, mime: string) => boolean;
  shareFile?: (b64: string, name: string, mime: string) => boolean;
  saveFileResult?: (b64: string, name: string, mime: string) => string;
  shareFileResult?: (b64: string, name: string, mime: string) => string;
}

export type SaveResult = 'saved' | 'shared' | 'browser' | 'unsupported';
export type NativeSaveKind = 'saveFile' | 'shareFile';
export type NativeSaveStatus = { ok: boolean; where?: string; error?: string };

export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return !!cap?.isNativePlatform?.();
}

/** The older injected object (app builds before the listener channel). */
export function nativeBridge(): NativeFileBridge | null {
  return legacyNative<NativeFileBridge>();
}

/** Base64 of the blob, in chunks so a large file cannot blow the argument limit. */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const readStatus = (raw: string): NativeSaveStatus => {
  try {
    return JSON.parse(raw) as NativeSaveStatus;
  } catch {
    return { ok: false, error: 'bad-status' };
  }
};

/** Long enough for a big export: the bytes cross the bridge, then the phone writes the file. */
const FILE_TIMEOUT_MS = 30000;

/**
 * One save/share attempt, through whichever channel the app exposes. The listener answers
 * with the same JSON status the injected object returns, so callers see one shape.
 */
export async function nativeSaveStatus(
  kind: NativeSaveKind,
  b64: string,
  filename: string,
  mime: string,
): Promise<NativeSaveStatus> {
  if (hasNativeListener()) {
    const raw = await callNative<unknown>('AttendoNative', `${kind}Result`, [b64, filename, mime], FILE_TIMEOUT_MS);
    if (typeof raw === 'string') return readStatus(raw);
    if (typeof raw === 'boolean') return { ok: raw };
    return { ok: false, error: 'timeout' };
  }
  const bridge = nativeBridge();
  if (!bridge) return { ok: false, error: 'no-bridge' };
  const withResult = kind === 'saveFile' ? bridge.saveFileResult : bridge.shareFileResult;
  const plain = kind === 'saveFile' ? bridge.saveFile : bridge.shareFile;
  try {
    if (typeof withResult === 'function') return readStatus(withResult.call(bridge, b64, filename, mime));
  } catch {
    /* fall through to the boolean method */
  }
  try {
    if (typeof plain === 'function') return { ok: !!plain.call(bridge, b64, filename, mime) };
  } catch {
    /* the caller reports the failure */
  }
  return { ok: false, error: 'fail' };
}

/** True when the app took the bytes (saved or shared). */
export async function saveOrShareBase64(
  kind: NativeSaveKind,
  b64: string,
  filename: string,
  mime: string,
): Promise<boolean> {
  return (await nativeSaveStatus(kind, b64, filename, mime)).ok;
}

/** Hands the bytes to the app: save first, then share. Null when the app has no bridge. */
export async function saveWithNativeBridge(
  blob: Blob,
  filename: string,
  mime: string,
): Promise<'saved' | 'shared' | null> {
  if (!hasNativeBridge()) return null;
  const b64 = await blobToBase64(blob);
  if ((await nativeSaveStatus('saveFile', b64, filename, mime)).ok) return 'saved';
  if ((await nativeSaveStatus('shareFile', b64, filename, mime)).ok) return 'shared';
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
