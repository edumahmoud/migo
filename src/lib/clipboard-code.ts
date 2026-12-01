'use client';

import { useEffect, useRef } from 'react';

/** Arabic-Indic / Persian digits to Latin. */
function toLatinDigits(raw: string): string {
  return raw.replace(/[٠-٩۰-۹]/g, (d) => {
    const c = d.charCodeAt(0);
    return String(c - (c >= 0x06f0 ? 0x06f0 : 0x0660));
  });
}

/** A 6-digit code found in clipboard text ("Your code is 123 456" works), or null. */
export function extractSixDigitCode(text: string | null | undefined): string | null {
  if (!text || text.length > 80) return null;
  const t = toLatinDigits(text).replace(/(\d)[\s-](?=\d)/g, '$1'); // "123 456" / "123-456"
  const runs = t.match(/\d+/g) ?? [];
  return runs.length === 1 && runs[0].length === 6 ? runs[0] : null;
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
