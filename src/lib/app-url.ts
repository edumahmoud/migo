/**
 * Where this app is served. One answer for every first-party link we build.
 *
 * The host moved from Netlify to Vercel, and two builders still fell back to the old Netlify host
 * when NEXT_PUBLIC_APP_URL was unset — which it is in the current deployment. That meant a
 * confirmation link and a receipt link could still be minted for a host we intend to shut down.
 * The default now follows the app, and a test fails if the old host appears anywhere in src.
 */
export const APP_BASE_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://attendo-lms.vercel.app').replace(/\/+$/, '');

/** The same host without a scheme, for intent:// URLs. */
export const APP_HOST = APP_BASE_URL.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
