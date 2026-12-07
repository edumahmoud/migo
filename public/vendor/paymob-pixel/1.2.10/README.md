# Paymob Pixel SDK (vendored)

`main.js` is the published Paymob Pixel bundle, unmodified.

- Package: `paymob-pixel` (npm), version **1.2.10** (MIT, © Paymob)
- Source: https://cdn.jsdelivr.net/npm/paymob-pixel@1.2.10/main.js
- Docs: https://developers.paymob.com/paymob-docs/developers/checkout-experiences/pixel-embedded

Why it is here instead of a CDN link: the payment sheet runs inside the Android
WebView, where a third-party CDN can fail silently. Served from our own origin,
pinned to a version, and loaded as a classic script, the only remaining failure
is a real network error, which the sheet now reports with a code.

The bundle carries its own CSS (it injects `window.__PAYMOB_PIXEL_CSS__`). The
`styles.css` / `main.css` files the docs mention are **not** published in the
package (both 404 on jsDelivr), so nothing else needs to be loaded.

To update: download the new `main.js`, bump `PIXEL_SDK_VERSION` in
`src/lib/payment/in-app-checkout.ts`, and update the paths above.
