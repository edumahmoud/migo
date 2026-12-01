'use client';

import { useEffect, useRef } from 'react';

/** Arabic-Indic / Persian digits to Latin. */
function toLatinDigits(raw: string): string {
  return raw.replace(/[٠-٩۰-۹]/g, (d) => {
    const c = d.charCodeAt(0);
    return String(c - (c >= 0x06f0 ? 0x06f0 : 0x0660));
  });
}

/** The single 6-digit code inside clipboard text ("Your code is 123 456", "123456 valid 5 min"), or null. */
export function extractSixDigitCode(text: string | null | undefined): string | null {
  if (!text || text.length > 300) return null;
  const t = toLatinDigits(text);
  const pick = (src: string): string | null => {
    const sixes = new Set((src.match(/\d+/g) ?? []).filter((r) => r.length === 6));
    return sixes.size === 1 ? [...sixes][0] : null;
  };
  // 1) a standalone 6-digit number; 2) digits split by spaces/dashes ("123 456", "12-34-56")
  return pick(t) ?? pick(t.replace(/(\d)[\s-](?=\d)/g, '$1'));
}

export type PasteResult = { code: string } | { error: 'unreadable' | 'nocode' };

/** Read the clipboard for a paste button and say why it failed. */
export async function pasteCodeFromClipboard(): Promise<PasteResult> {
  const text = await readClipboardText();
  if (text === null) return { error: 'unreadable' };
  const code = extractSixDigitCode(text);
  return code ? { code } : { error: 'nocode' };
}

/** Arabic message for a failed paste. */
export function pasteErrorMessage(error: 'unreadable' | 'nocode', ar: boolean): string {
  if (error === 'unreadable') {
    return ar
      ? 'مش قادر أقرأ الحافظة. اضغط مطولاً على الخانات واختار لصق.'
      : 'Could not read the clipboard. Long-press the boxes and choose Paste.';
  }
  return ar
    ? 'الحافظة مفيهاش كود من 6 أرقام. انسخ الكود وجرّب تاني.'
    : 'The clipboard has no 6-digit code. Copy the code and try again.';
}

/** True inside the Capacitor app (APK), false in a regular browser. */
export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return !!cap?.isNativePlatform?.();
}

type CapClipboard = { read?: () => Promise<{ value?: string }> };

/** Read the clipboard text: native Clipboard plugin if the app has it, else the web API. */
export async function readClipboardText(): Promise<string | null> {
  try {
    const cap = (window as unknown as { Capacitor?: { Plugins?: { Clipboard?: CapClipboard } } }).Capacitor;
    const native = cap?.Plugins?.Clipboard;
    if (native?.read) {
      const r = await native.read();
      if (typeof r?.value === 'string') return r.value;
    }
  } catch { /* fall through to the web API */ }
  try {
    if (navigator.clipboard?.readText) return await navigator.clipboard.readText();
  } catch { /* permission denied or no user gesture */ }
  return null;
}

/**
 * Auto-fill a one-time code from the clipboard (APK only) when the screen opens or
 * the app comes back to the foreground. Silent when the browser refuses (it often needs a
 * user gesture or permission): the on-screen paste button covers that case.
 * Each distinct clipboard value is used once.
 */
export function useClipboardCodeAutofill(enabled: boolean, onCode: (code: string) => void) {
  const used = useRef<string | null>(null);
  const cb = useRef(onCode);
  cb.current = onCode;

  useEffect(() => {
    if (!enabled || !isNativeApp()) return; // app only; browsers use the paste button
    let alive = true;
    const attempt = async () => {
      if (document.visibilityState !== 'visible') return;
      const code = extractSixDigitCode(await readClipboardText());
      if (!alive || !code || used.current === code) return;
      used.current = code;
      cb.current(code);
    };
    void attempt();
    const onVis = () => { void attempt(); };
    window.addEventListener('focus', onVis);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      window.removeEventListener('focus', onVis);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [enabled]);
}
