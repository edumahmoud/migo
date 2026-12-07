/**
 * MOCK Paymob Pixel — preview only, never used in production.
 *
 * Stands in for https://cdn.jsdelivr.net/npm/paymob-pixel so the in-app payment
 * sheet can be rendered and screenshotted without a real public key. It draws a
 * placeholder card form with a visible MOCK badge and never calls Paymob.
 *
 * Flags read from the page (set by /dev/in-app-preview):
 *   window.__MOCK_PIXEL_DELAY__   ms before window.Pixel is defined (loading state)
 *   window.__MOCK_PIXEL_FAIL__    true = pretend the script could not load
 *   window.__MOCK_PIXEL_AUTOPAY__ ms after render to fire afterPaymentComplete
 *   window.__MOCK_PIXEL_VARIANT__ 'sheet' | 'summary' | 'focus' (field styling)
 */
(function () {
  if (window.__MOCK_PIXEL_FAIL__) {
    throw new Error('mock pixel: simulated load failure');
  }

  var V = window.__MOCK_PIXEL_VARIANT__ || 'sheet';
  var DARK = V === 'focus';
  var LOGIN = V === 'login';

  var t = LOGIN
    ? { label: '#374151', value: '#9ca3af', border: '#e5e7eb', bg: 'rgba(249,250,251,.5)', badge: '#fee2e2', badgeText: '#b91c1c', cta: 'linear-gradient(to left, #0369a1, #0d9488)', ctaText: '#ffffff' }
    : DARK
    ? { label: 'rgba(204,251,241,.75)', value: 'rgba(255,255,255,.35)', border: 'rgba(255,255,255,.18)', bg: 'rgba(255,255,255,.07)', badge: 'rgba(251,113,133,.18)', badgeText: '#fda4af', cta: '#14b8a6', ctaText: '#04211f' }
    : V === 'summary'
      ? { label: '#64748b', value: '#94a3b8', border: 'transparent', bg: '#f1f5f9', badge: '#fee2e2', badgeText: '#b91c1c', cta: '#0d9488', ctaText: '#ffffff' }
      : { label: '#475569', value: '#94a3b8', border: '#cbd5e1', bg: '#ffffff', badge: '#fee2e2', badgeText: '#b91c1c', cta: '#0d9488', ctaText: '#ffffff' };

  var radius = LOGIN ? '6px' : V === 'summary' ? '10px' : '12px';
  var fieldH = LOGIN ? '44px' : '42px';

  // When the preview asks for the "card complete" state, the mock also fills
  // its own fields — otherwise a screenshot would show a completed card above an
  // empty form, which the real SDK can never produce.
  var FILLED = !!window.__MOCK_PIXEL_CARD_VALID__;

  function field(label, placeholder, mono, filledValue) {
    var value = FILLED && filledValue ? filledValue : placeholder;
    var color = FILLED && filledValue ? '#111827' : t.value;
    return '<div style="margin-top:10px">' +
      '<label style="display:block;font:500 ' + (LOGIN ? '12px' : '11px') + ' system-ui;color:' + t.label + ';margin-bottom:5px;text-align:right">' + label + '</label>' +
      '<div style="height:' + fieldH + ';border:1px solid ' + t.border + ';border-radius:' + radius + ';background:' + t.bg + ';display:flex;align-items:center;justify-content:flex-end;padding:0 12px;font:400 13px ' + (mono ? 'ui-monospace' : 'system-ui') + ';color:' + color + '">' + value + '</div>' +
      '</div>';
  }

  function build(host, options) {
    host.innerHTML = '';
    host.style.direction = 'rtl';
    host.innerHTML =
      '<div style="position:relative;' + (V === 'summary' ? '' : 'padding-top:14px') + '">' +
      '<div style="position:absolute;top:' + (V === 'summary' ? '-6px' : '0') + ';left:0;font:700 9px/1 system-ui;letter-spacing:.04em;color:' + t.badgeText + ';background:' + t.badge + ';border-radius:5px;padding:3px 5px">MOCK</div>' +
      field('رقم البطاقة', '•••• •••• •••• ••••', true, '5123 4500 0000 0008') +
      '<div style="display:flex;gap:10px;direction:rtl">' +
      '<div style="flex:1">' + field('تاريخ الانتهاء', 'MM/YY', true, '01/39') + '</div>' +
      '<div style="flex:1">' + field('CVV', '•••', true) + '</div>' +
      '</div>' +
      field('اسم حامل البطاقة', 'الاسم كما هو على البطاقة', false, 'طالب تجريبي') +
      (options && options.showSaveCard
        ? '<label style="display:flex;align-items:center;gap:7px;margin-top:12px;font:500 12px system-ui;color:' + t.label + ';direction:rtl;cursor:pointer">' +
          '<span style="display:flex;height:16px;width:16px;align-items:center;justify-content:center;border-radius:4px;background:#0d9488;color:#fff;font:700 11px system-ui">✓</span>' +
          'حفظ البطاقة للمرة القادمة</label>'
        : '') +
      (options && options.disablePay
        ? ''
        : '<button id="mock-pay" type="button" style="margin-top:14px;width:100%;height:' + (LOGIN ? '44px' : '46px') + ';border:0;border-radius:' + radius + ';background:' + t.cta + ';color:' + t.ctaText + (LOGIN ? ';box-shadow:0 10px 20px -8px rgba(2,132,199,.55)' : '') + ';font:600 ' + (LOGIN ? '15px' : '14px') + ' system-ui;cursor:pointer">ادفع الآن</button>') +
      '</div>';
    return host.querySelector('#mock-pay');
  }

  function definePixel() {
    window.Pixel = function Pixel(options) {
      var host = document.getElementById(options.elementId);
      var self = this;
      // Mirrors Pixel's outside-pay path: our own CTA triggers the payment.
      self.pay = function () {
        if (options.afterPaymentComplete) options.afterPaymentComplete({ mock: true });
      };
      // Documented outside-pay path: window.dispatchEvent(new Event('payFromOutside')).
      window.addEventListener('payFromOutside', function () { self.pay(); });
      if (!host) return;
      var delay = Number(window.__MOCK_PIXEL_DELAY__ || 0);
      var start = function () {
        var btn = build(host, options);
        if (btn && options.afterPaymentComplete) {
          btn.addEventListener('click', function () { options.afterPaymentComplete({ mock: true }); });
        }
        // Pretend the student finished typing, so the sheet's validity state shows.
        if (options.cardValidationChanged && window.__MOCK_PIXEL_CARD_VALID__) {
          setTimeout(function () { options.cardValidationChanged(true); }, 250);
        }
        if (options.afterPaymentComplete && window.__MOCK_PIXEL_AUTOPAY__) {
          setTimeout(function () { options.afterPaymentComplete({ mock: true }); }, Number(window.__MOCK_PIXEL_AUTOPAY__));
        }
      };
      if (delay > 0) setTimeout(start, delay); else start();
    };
  }

  // A delayed definition keeps the sheet in its real "loading" state.
  var bootDelay = Number(window.__MOCK_PIXEL_DELAY__ || 0);
  if (bootDelay > 0) setTimeout(definePixel, bootDelay); else definePixel();
})();
