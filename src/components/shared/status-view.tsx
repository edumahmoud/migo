import Link from 'next/link';

export const STATUS_COPY: Record<number, { ar: [string, string]; en: [string, string] }> = {
  401: { ar: ['يلزم تسجيل الدخول', 'من فضلك سجّل الدخول للوصول إلى هذه الصفحة.'], en: ['Sign in required', 'Please sign in to access this page.'] },
  403: { ar: ['غير مسموح بالوصول', 'ليست لديك صلاحية لفتح هذه الصفحة.'], en: ['Access denied', 'You do not have permission to open this page.'] },
  404: { ar: ['الصفحة غير موجودة', 'الرابط الذي فتحته غير صحيح أو تم نقله.'], en: ['Page not found', 'The link you opened is wrong or has moved.'] },
  405: { ar: ['طريقة الطلب غير مسموحة', 'لا يمكن فتح هذا العنوان بهذه الطريقة.'], en: ['Method not allowed', 'This address cannot be opened this way.'] },
  429: { ar: ['محاولات كثيرة', 'من فضلك انتظر قليلاً ثم حاول مرة أخرى.'], en: ['Too many requests', 'Please wait a moment and try again.'] },
  500: { ar: ['حدث خطأ في الخادم', 'نعمل على حل المشكلة. حاول مرة أخرى بعد قليل.'], en: ['Server error', 'Something went wrong on our side. Please try again shortly.'] },
  503: { ar: ['الخدمة غير متاحة مؤقتاً', 'نقوم بأعمال صيانة. عد بعد قليل.'], en: ['Service unavailable', 'We are doing maintenance. Please come back shortly.'] },
};

// Pure CSS animations (no JS, no framer-motion): the page stays a light
// server component, and every animation is disabled under
// prefers-reduced-motion.
const css = `
  @keyframes sv-fade-up { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: translateY(0); } }
  @keyframes sv-pop { 0% { opacity: 0; transform: scale(.6); } 70% { transform: scale(1.05); } 100% { opacity: 1; transform: scale(1); } }
  @keyframes sv-float { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-14px); } }
  .sv-card { animation: sv-fade-up .5s ease-out both; }
  .sv-logo { animation: sv-pop .5s ease-out .1s both; }
  .sv-code { animation: sv-fade-up .5s ease-out .2s both; }
  .sv-text { animation: sv-fade-up .5s ease-out .3s both; }
  .sv-btn  { animation: sv-fade-up .5s ease-out .4s both; transition: transform .2s ease, box-shadow .2s ease; }
  .sv-btn:hover { transform: translateY(-2px); box-shadow: 0 12px 24px rgba(3,105,161,.28); }
  .sv-blob1 { animation: sv-float 7s ease-in-out infinite; }
  .sv-blob2 { animation: sv-float 9s ease-in-out 1.2s infinite; }
  @media (prefers-reduced-motion: reduce) {
    .sv-card, .sv-logo, .sv-code, .sv-text, .sv-btn, .sv-blob1, .sv-blob2 { animation: none !important; }
    .sv-btn { transition: none; }
    .sv-btn:hover { transform: none; }
  }
`;

export default function StatusView({ code }: { code: number }) {
  const c = STATUS_COPY[code] ?? STATUS_COPY[500];
  const shown = STATUS_COPY[code] ? code : 500;
  return (
    <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, background: 'linear-gradient(135deg,#f0f9ff 0%,#ffffff 50%,#f0fdfa 100%)', fontFamily: 'system-ui, sans-serif', position: 'relative', overflow: 'hidden' }}>
      <style>{css}</style>
      {/* soft floating brand blobs */}
      <div className="sv-blob1" aria-hidden style={{ position: 'absolute', top: -80, insetInlineEnd: -80, width: 260, height: 260, borderRadius: '50%', background: 'radial-gradient(circle,rgba(125,211,252,.35),transparent 70%)', pointerEvents: 'none' }} />
      <div className="sv-blob2" aria-hidden style={{ position: 'absolute', bottom: -90, insetInlineStart: -90, width: 300, height: 300, borderRadius: '50%', background: 'radial-gradient(circle,rgba(94,234,212,.30),transparent 70%)', pointerEvents: 'none' }} />
      <div className="sv-card" style={{ position: 'relative', maxWidth: 460, width: '100%', background: 'rgba(255,255,255,.92)', borderRadius: 24, padding: '36px 28px', textAlign: 'center', boxShadow: '0 10px 30px rgba(3,105,161,.12)', border: '1px solid rgba(186,230,253,.6)' }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="sv-logo" src="/api/icon/192" alt="AttenDo" width={64} height={64} style={{ margin: '0 auto', borderRadius: 16, boxShadow: '0 6px 18px rgba(3,105,161,.25)', display: 'block' }} />
        <div className="sv-code" style={{ fontSize: 64, fontWeight: 800, lineHeight: 1.1, marginTop: 14, background: 'linear-gradient(90deg,#0369a1,#0d9488)', WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' }}>{shown}</div>
        <div className="sv-text">
          <h1 dir="rtl" style={{ fontSize: 22, margin: '12px 0 6px', color: '#0f172a' }}>{c.ar[0]}</h1>
          <p dir="rtl" style={{ margin: 0, color: '#475569', lineHeight: 1.7 }}>{c.ar[1]}</p>
          <hr style={{ margin: '20px 0', border: 0, borderTop: '1px solid #e2e8f0' }} />
          <h2 dir="ltr" style={{ fontSize: 18, margin: '0 0 6px', color: '#0f172a' }}>{c.en[0]}</h2>
          <p dir="ltr" style={{ margin: 0, color: '#475569', lineHeight: 1.6 }}>{c.en[1]}</p>
        </div>
        <Link href="/" className="sv-btn" style={{ display: 'inline-block', marginTop: 24, padding: '12px 28px', borderRadius: 14, background: 'linear-gradient(90deg,#0369a1,#0d9488)', color: '#fff', textDecoration: 'none', fontWeight: 600, boxShadow: '0 8px 20px rgba(3,105,161,.22)' }}>
          الرئيسية / Home
        </Link>
      </div>
    </main>
  );
}
