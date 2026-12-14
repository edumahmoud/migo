import { describe, expect, it } from 'bun:test';
import { appReturnIntentUrl, shouldOfferAppReturn, shouldAutoOpenApp, isInsideAppWebView, ANDROID_APP_PACKAGE } from './app-return';

const chromeAndroid =
  'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const customTabAndroid = chromeAndroid;
const webviewAndroid =
  'Mozilla/5.0 (Linux; Android 14; SM-A546E; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36';
const appMarkerAndroid =
  'Mozilla/5.0 (Linux; Android 14; SM-A546E; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 AttenDo/0.4.91';
const iphoneSafari =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const desktopChrome =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

describe('shouldOfferAppReturn', () => {
  it('offers the app when the redirect landed in an Android browser', () => {
    expect(shouldOfferAppReturn(chromeAndroid)).toBe(true);
    expect(shouldOfferAppReturn(customTabAndroid)).toBe(true);
  });

  it('stays quiet inside the app WebView', () => {
    expect(shouldOfferAppReturn(webviewAndroid)).toBe(false);
    expect(shouldOfferAppReturn(appMarkerAndroid)).toBe(false);
  });

  it('stays quiet where intent:// cannot work', () => {
    expect(shouldOfferAppReturn(iphoneSafari)).toBe(false);
    expect(shouldOfferAppReturn(desktopChrome)).toBe(false);
    expect(shouldOfferAppReturn('')).toBe(false);
  });
});

describe('appReturnIntentUrl', () => {
  it('targets our host and the installed package', () => {
    const url = appReturnIntentUrl('lms-attendo.vercel.app');
    expect(url).toStartWith('intent://lms-attendo.vercel.app/#Intent;');
    expect(url).toContain(`package=${ANDROID_APP_PACKAGE}`);
    expect(url).toContain('scheme=https');
    expect(url).toContain('S.browser_fallback_url=https%3A%2F%2Flms-attendo.vercel.app%2F');
    expect(url).toEndWith(';end');
  });

  it('accepts a host that still carries a scheme and path', () => {
    expect(appReturnIntentUrl('https://lms-attendo.vercel.app/some/path')).toContain('intent://lms-attendo.vercel.app/');
  });
});

describe('shouldAutoOpenApp — the email-confirmation hand-off', () => {
  // The confirmation page used to navigate to an intent:// URL on any Android
  // user agent. Inside the app's own WebView that is a main-frame navigation the
  // WebView cannot load, so Capacitor showed its bundled "no internet" page and
  // the person had to press retry to get back. These are the real user agents.
  it('does not hand off from inside the app WebView', () => {
    expect(shouldAutoOpenApp(webviewAndroid)).toBe(false);
    expect(shouldAutoOpenApp(appMarkerAndroid)).toBe(false);
  });

  it('does not hand off when the Capacitor bridge says it is native', () => {
    expect(shouldAutoOpenApp(chromeAndroid, true)).toBe(false);
    expect(isInsideAppWebView(chromeAndroid, true)).toBe(true);
  });

  it('hands off from a real Android browser', () => {
    expect(shouldAutoOpenApp(chromeAndroid)).toBe(true);
    expect(shouldAutoOpenApp(customTabAndroid)).toBe(true);
  });

  it('never hands off from iPhone, desktop or an empty user agent', () => {
    expect(shouldAutoOpenApp(iphoneSafari)).toBe(false);
    expect(shouldAutoOpenApp(desktopChrome)).toBe(false);
    expect(shouldAutoOpenApp('')).toBe(false);
  });
});
