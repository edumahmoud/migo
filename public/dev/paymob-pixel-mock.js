/**
 * MOCK Paymob Pixel — preview only, never used in production.
 *
 * Stands in for https://cdn.jsdelivr.net/npm/paymob-pixel so the in-app payment
 * sheet can be rendered and screenshotted without a real public key. It draws a
 * placeholder card form with a visible MOCK badge and never calls Paymob.
 *
 * Flags read from the page (set by /dev/in-app-preview):
 *   window.__MOCK_PIXEL_DELAY__  ms to wait before the form appears (loading state)
 *   window.__MOCK_PIXEL_FAIL__   true = pretend the script could not load
 *   window.__MOCK_PIXEL_AUTOPAY__ ms after render to fire afterPaymentComplete
 */
(function () {
  if (window.__MOCK_PIXEL_FAIL__) {
    throw new Error('mock pixel: simulated load failure');
  }

  function build(host) {
    host.innerHTML = '';
    host.style.direction = 'rtl';
    host.innerHTML =
      '<div style="position:relative;border:1px dashed #94a3b8;border-radius:12px;padding:14px;background:#f8fafc">' +
      '<div style="position:absolute;top:8px;left:8px;font:600 10px/1 system-ui;color:#b91c1c;background:#fee2e2;border-radius:6px;padding:3px 6px">MOCK</div>' +
      '<div style="font:600 12px/1.6 system-ui;color:#0f172a;margin-bottom:8px;text-align:right">بيانات البطاقة (واجهة وهمية للمعاينة)</div>' +
      '<label style="display:block;font:400 11px system-ui;color:#475569;margin-bottom:4px;text-align:right">رقم البطاقة</label>' +
      '<div style="height:38px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;display:flex;align-items:center;justify-content:flex-end;padding:0 10px;font:400 13px ui-monospace;color:#94a3b8">•••• •••• •••• ••••</div>' +
      '<div style="display:flex;gap:8px;margin-top:10px;direction:rtl">' +
      '<div style="flex:1"><label style="display:block;font:400 11px system-ui;color:#475569;margin-bottom:4px;text-align:right">تاريخ الانتهاء</label><div style="height:38px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;display:flex;align-items:center;justify-content:flex-end;padding:0 10px;font:400 13px ui-monospace;color:#94a3b8">MM/YY</div></div>' +
      '<div style="flex:1"><label style="display:block;font:400 11px system-ui;color:#475569;margin-bottom:4px;text-align:right">CVV</label><div style="height:38px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;display:flex;align-items:center;justify-content:flex-end;padding:0 10px;font:400 13px ui-monospace;color:#94a3b8">•••</div></div>' +
      '</div>' +
      '<label style="display:block;font:400 11px system-ui;color:#475569;margin:10px 0 4px;text-align:right">اسم حامل البطاقة</label>' +
      '<div style="height:38px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;display:flex;align-items:center;justify-content:flex-end;padding:0 10px;font:400 13px system-ui;color:#94a3b8">الاسم كما هو على البطاقة</div>' +
      '<button id="mock-pay" type="button" style="margin-top:12px;width:100%;height:40px;border:0;border-radius:10px;background:#0d9488;color:#fff;font:600 13px system-ui;cursor:pointer">ادفع الآن</button>' +
      '</div>';
    return host.querySelector('#mock-pay');
  }

  function definePixel() {
  window.Pixel = function Pixel(options) {
    var host = document.getElementById(options.elementId);
    if (!host) return;
    var delay = Number(window.__MOCK_PIXEL_DELAY__ || 0);
    var start = function () {
      var btn = build(host);
      if (btn && options.afterPaymentComplete) {
        btn.addEventListener('click', function () { options.afterPaymentComplete({ mock: true }); });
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
