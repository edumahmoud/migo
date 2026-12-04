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
