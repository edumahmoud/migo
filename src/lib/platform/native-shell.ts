import { callNativeNoWait, hasNativeListener, legacyNative } from '@/lib/native-bridge';

/**
 * Is this page running inside the Android app (Capacitor webview)?
 *
 * The full-screen payment sheet is app-only: on the web the student keeps the
 * hosted Paymob redirect, which is the flow that already works there. Inside
 * the APK the sheet is what makes paying feel native.
 */
export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  try {
    if (cap?.isNativePlatform?.()) return true;
  } catch {
    // a broken bridge must never break checkout
  }
  // Fallback for shells that do not expose the bridge early enough.
  return /AttenDoApp|Capacitor/i.test(window.navigator.userAgent);
}

/**
 * Hand a URL to the device instead of navigating our own page.
 *
 * Inside the app the bridge opens the system browser (the same path the hosted
 * checkout uses), so the wallet app can take over for an approval and the sheet
 * stays on screen. On the web it is a new tab, which keeps our page alive too.
 */
export function openExternal(url: string): boolean {
  if (typeof window === 'undefined' || !url) return false;
  // The listener channel answers asynchronously, so this one is fire-and-forget: the app
  // opens the system browser for a Paymob URL, which is the only thing this is used for.
  if (hasNativeListener()) {
    callNativeNoWait('AttendoNative', 'openCheckout', [url]);
    return true;
  }
  const nat = legacyNative<{ openCheckout?: (u: string) => boolean }>();
  if (nat && typeof nat.openCheckout === 'function') {
    try {
      if (nat.openCheckout(url)) return true;
    } catch {
      // fall through to a plain tab
    }
  }
  try {
    // A blocked popup returns null: the caller must fall back to a same-tab
    // navigation instead of assuming the page opened.
    const opened = window.open(url, '_blank', 'noopener,noreferrer');
    return opened !== null;
  } catch {
    return false;
  }
}

/**
 * Is the embedded payment sheet offered on this surface?
 *
 * Yes everywhere: the app and the browser both get the embedded form. Setting
 * `NEXT_PUBLIC_INAPP_CHECKOUT_WEB=0` puts the web back on the hosted redirect
 * without a code change, which is the escape hatch if a browser misbehaves.
 */
export function inAppCheckoutAllowedHere(): boolean {
  if (isNativeApp()) return true;
  return (process.env.NEXT_PUBLIC_INAPP_CHECKOUT_WEB ?? '').trim() !== '0';
}
