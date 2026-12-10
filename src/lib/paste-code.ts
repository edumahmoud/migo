import { callNative, hasNativeListener, legacyNative } from '@/lib/native-bridge';

/** Reads a 6-digit code from the clipboard. In the Android app it uses the native bridge (the WebView refuses navigator.clipboard). */
export type PasteResult = { code: string } | { error: 'unreadable' | 'no-code' };

function toLatinDigits(s: string): string {
  return s.replace(/[٠-٩۰-۹]/g, (d) => {
    const c = d.charCodeAt(0);
    return String(c - (c >= 0x06f0 ? 0x06f0 : 0x0660));
  });
}

export async function pasteCodeFromClipboard(): Promise<PasteResult> {
  let text: string | null = null;
  try {
    if (hasNativeListener()) {
      const v = await callNative<string>('AttendoNative', 'readClipboard');
      text = typeof v === 'string' ? v : null;
    }
    if (text === null) {
      const native = legacyNative<{ readClipboard?: () => string }>();
      if (native && typeof native.readClipboard === 'function') {
        text = native.readClipboard() ?? '';
      } else if (navigator.clipboard?.readText) {
        text = await navigator.clipboard.readText();
      }
    }
  } catch {
    text = null;
  }
  if (text === null) return { error: 'unreadable' };
  const m = toLatinDigits(text).match(/(?<!\d)\d{6}(?!\d)/);
  if (m) return { code: m[0] };
  const only = toLatinDigits(text).replace(/\D/g, '');
  return only.length === 6 ? { code: only } : { error: 'no-code' };
}

export function pasteErrorMessage(error: 'unreadable' | 'no-code', ar: boolean): string {
  if (error === 'no-code') return ar ? 'لا يوجد رمز مكوّن من 6 أرقام في الحافظة' : 'No 6-digit code in the clipboard';
  return ar ? 'تعذّرت قراءة الحافظة. الصق الرمز في الخانات مباشرة.' : 'Could not read the clipboard. Paste into the boxes directly.';
}
