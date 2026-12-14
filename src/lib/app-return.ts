/**
 * "Back to the app" support for the payment return.
 *
 * A payment made inside the Android app finishes in an external browser: the
 * app's WebView hands Paymob's domain to Chrome, Paymob then redirects the
 * browser to our own https URL, and Android does not route a server redirect
 * back into the app (App Links are only followed for user-initiated
 * navigations). So the student is left sitting on the site in Chrome.
 *
 * The way back is a real tap: an intent:// URL that hands our own link to the
 * installed app. These helpers decide when to offer it and build the URL.
 */

/** The app's package name (matches public/.well-known/assetlinks.json). */
export const ANDROID_APP_PACKAGE = 'app.attendo.lms';

/**
 * True when the current browser is an Android browser outside our own app
 * WebView, i.e. the place a Paymob redirect leaves the student.
 *
 * - Chrome / Chrome Custom Tabs on Android: yes.
 * - Our app's own WebView (UA contains "; wv)" or the app marker): no, the
 *   redirect already came back inside the app.
 * - Desktop or iOS: no (no intent:// support; the app is Android-only).
 */
export function shouldOfferAppReturn(userAgent: string): boolean {
  if (!/Android/i.test(userAgent)) return false;
  if (/;\s*wv\)/i.test(userAgent)) return false;
  if (/AttenDo/i.test(userAgent)) return false;
  return true;
}

/**
 * intent:// URL that opens our host in the installed app, with a browser
 * fallback for phones that do not have it installed.
 */
export function appReturnIntentUrl(host: string): string {
  const cleanHost = host.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const fallback = encodeURIComponent(`https://${cleanHost}/`);
  return `intent://${cleanHost}/#Intent;scheme=https;package=${ANDROID_APP_PACKAGE};S.browser_fallback_url=${fallback};end`;
}

/**
 * True when this page is running inside our own app's WebView rather than a
 * browser. Capacitor's Android WebView marks itself with "; wv)" in the user
 * agent, and the app marker is a second signal.
 */
export function isInsideAppWebView(userAgent: string, capacitorNative = false): boolean {
  if (capacitorNative) return true;
  if (/;\s*wv\)/i.test(userAgent)) return true;
  return /AttenDo/i.test(userAgent);
}

/**
 * Whether the page should hand the person to the app with an intent:// URL.
 *
 * Only ever true in an Android browser. Inside our own WebView the intent URL
 * is a main-frame navigation the WebView cannot load: Capacitor tries to load
 * it (allowNavigation is "*"), the load fails, and the person is left on the
 * bundled «تعذر الاتصال بالإنترنت» page instead of the screen they were going to.
 */
export function shouldAutoOpenApp(userAgent: string, capacitorNative = false): boolean {
  if (isInsideAppWebView(userAgent, capacitorNative)) return false;
  return shouldOfferAppReturn(userAgent);
}
