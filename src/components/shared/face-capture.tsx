'use client';

import { tr } from '@/lib/tr';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, X, RotateCcw, Camera, ShieldCheck } from 'lucide-react';

/* eslint-disable @typescript-eslint/no-explicit-any */
// Face check in the browser/app. Models run on the phone (open source face-api, loaded from a CDN, free).
// Only a 128-number embedding leaves the phone; the photo never does. The server does the matching.

const BASE = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.13';
let loading: Promise<any> | null = null;

function loadFaceApi(): Promise<any> {
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const done = async () => {
      try {
        const f = (window as any).faceapi;
        await Promise.all([
          f.nets.tinyFaceDetector.loadFromUri(`${BASE}/model`),
          f.nets.faceLandmark68Net.loadFromUri(`${BASE}/model`),
          f.nets.faceRecognitionNet.loadFromUri(`${BASE}/model`),
        ]);
        resolve(f);
      } catch (e) { loading = null; reject(e); }
    };
    if ((window as any).faceapi) { void done(); return; }
    const s = document.createElement('script');
    s.src = `${BASE}/dist/face-api.js`;
    s.onload = () => void done();
    s.onerror = () => { loading = null; reject(new Error('load')); };
    document.head.appendChild(s);
  });
  return loading;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Phase = 'starting' | 'ready' | 'error';
type FaceState = 'none' | 'found' | 'ok';

export function FaceCapture({ mode, onDone }: { mode: 'enroll' | 'verify'; onDone: (embeddings: number[][] | null, error?: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [msg, setMsg] = useState(tr('جارٍ تجهيز الكاميرا...', 'Starting the camera...'));
  const [busy, setBusy] = useState(true);
  const [phase, setPhase] = useState<Phase>('starting');
  const [face, setFace] = useState<FaceState>('none');
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<{ text: string; retry: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const cancelled = useRef(false);

  const close = useCallback(() => {
    cancelled.current = true;
    onDone(null);
  }, [onDone]);

  useEffect(() => {
    cancelled.current = false;
    let stream: MediaStream | null = null;
    setError(null);
    setFace('none');
    setProgress(0);
    setBusy(true);
    setPhase('starting');
    setMsg(tr('جارٍ تجهيز الكاميرا...', 'Starting the camera...'));

    const fail = (text: string, retry: boolean) => {
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      setBusy(false);
      setPhase('error');
      setError({ text, retry });
    };

    (async () => {
      try {
        const f = await loadFaceApi();
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 480, height: 480 }, audio: false });
        const v = videoRef.current;
        if (!v || cancelled.current) { stream?.getTracks().forEach((t) => t.stop()); return; }
        v.srcObject = stream;
        await v.play();
        setBusy(false);
        setPhase('ready');
        const opts = new f.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
        const detect = async () => f.detectSingleFace(v, opts).withFaceLandmarks().withFaceDescriptor();
        const yaw = (r: any) => {
          const p = r.landmarks.positions;
          return (p[30].x - p[0].x) / Math.max(1, p[16].x - p[0].x);
        };
        const frontal = (r: any) => Math.abs(yaw(r) - 0.5) < 0.08 && r.detection.score > 0.6;
        const out: number[][] = [];

        if (mode === 'enroll') {
          setMsg(tr('انظر إلى الكاميرا وأبقِ وجهك داخل الإطار', 'Look at the camera and keep your face inside the frame'));
          const t0 = Date.now();
          while (out.length < 3 && Date.now() - t0 < 60000 && !cancelled.current) {
            const r = await detect();
            if (r && frontal(r)) {
              out.push(Array.from(r.descriptor as Float32Array));
              setProgress(out.length);
              setFace('ok');
              setMsg(tr(`جيد ${out.length}/3، أبقِ وجهك ثابتًا`, `Good ${out.length}/3, hold still`));
              await wait(900);
            } else {
              setFace(r ? 'found' : 'none');
              await wait(250);
            }
          }
        } else {
          setMsg(tr('انظر إلى الكاميرا', 'Look at the camera'));
          const t0 = Date.now();
          let turned = false;
          let ok = false;
          while (Date.now() - t0 < 45000 && !cancelled.current) {
            const r = await detect();
            if (!r) { setFace('none'); await wait(200); continue; }
            const y = yaw(r);
            if (!turned) {
              setFace(frontal(r) ? 'ok' : 'found');
              if (frontal(r)) setMsg(tr('أدر رأسك قليلًا نحو اليمين', 'Turn your head slightly to the right'));
              if (y < 0.33 || y > 0.67) { turned = true; setMsg(tr('حسنًا، انظر الآن إلى الكاميرا مرة أخرى', 'Good, now look at the camera again')); }
            } else if (frontal(r)) {
              out.push(Array.from(r.descriptor as Float32Array));
              ok = true;
              break;
            }
            await wait(200);
          }
          if (!ok) out.length = 0;
        }
        if (cancelled.current) return;
        stream?.getTracks().forEach((t) => t.stop());
        stream = null;
        if (out.length === 0) {
          fail(tr('الوجه غير واضح. اقترب من الكاميرا وحسّن الإضاءة وحاول مرة أخرى', 'Your face is not clear. Move closer, improve the light and try again'), true);
          return;
        }
        onDone(out);
      } catch (e: any) {
        const name = e?.name;
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          fail(tr('صلاحية الكاميرا مرفوضة. اسمح للتطبيق باستخدام الكاميرا من إعدادات الهاتف وحاول مرة أخرى', 'Camera permission is denied. Allow the camera from your phone settings and try again'), true);
        } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
          fail(tr('لا توجد كاميرا متاحة على هذا الجهاز', 'No camera is available on this device'), false);
        } else if (name === 'NotReadableError') {
          fail(tr('الكاميرا قيد الاستخدام في تطبيق آخر. أغلقه وحاول مرة أخرى', 'The camera is used by another app. Close it and try again'), true);
        } else {
          fail(tr('تعذر تشغيل الكاميرا أو تحميل التحقق. تحقق من اتصال الإنترنت وحاول مرة أخرى', 'Could not start the camera or load the check. Check your internet and try again'), true);
        }
      }
    })();

    return () => { cancelled.current = true; stream?.getTracks().forEach((t) => t.stop()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, mode]);

  const ringClass =
    face === 'ok'
      ? 'border-teal-400 shadow-[0_0_0_4px_rgba(45,212,191,0.25)]'
      : face === 'found'
        ? 'border-sky-400'
        : 'border-white/70';

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-slate-950/85 p-3 backdrop-blur-sm" dir="rtl">
      <div className="w-full max-w-sm overflow-hidden rounded-3xl border border-white/10 bg-card shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-4">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-100 text-sky-700 dark:bg-white/15 dark:border dark:border-border dark:text-foreground">
              {mode === 'enroll' ? <Camera className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
            </span>
            <div>
              <h3 className="text-sm font-bold text-foreground">{mode === 'enroll' ? tr('تسجيل الوجه', 'Register face') : tr('التحقق بالوجه', 'Face check')}</h3>
              <p className="text-[11px] text-muted-foreground">{tr('تُعالَج الصورة على جهازك، ويُرسَل الترميز الرقمي فقط', 'The photo stays on your phone; only numbers are sent')}</p>
            </div>
          </div>
          <button
            onClick={close}
            className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label={tr('إغلاق', 'Close')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Camera with oval guide */}
        <div className="relative mx-auto aspect-[3/4] max-h-[58vh] w-full overflow-hidden bg-black">
          <video ref={videoRef} playsInline muted className="h-full w-full -scale-x-100 object-cover" />

          {/* dim outside the oval */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div
              className={`h-[70%] w-[62%] rounded-[50%] border-4 transition-colors duration-200 ${ringClass}`}
              style={{ boxShadow: '0 0 0 9999px rgba(2,6,23,0.55)' }}
            />
          </div>

          {/* top status chip */}
          <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1 text-[11px] font-medium text-white backdrop-blur-sm">
              {busy || phase === 'starting' ? <Loader2 className="h-3 w-3 animate-spin" /> : <span className={`h-2 w-2 rounded-full ${face === 'ok' ? 'bg-teal-400 dark:bg-white/10 dark:border dark:border-border' : face === 'found' ? 'bg-sky-400 dark:bg-white/10 dark:border dark:border-border' : 'bg-white/60'}`} />}
              {busy || phase === 'starting'
                ? tr('جاري التحضير...', 'Preparing...')
                : phase === 'error'
                  ? tr('متوقف', 'Stopped')
                  : face === 'ok'
                    ? tr('جيد، ابقَ ثابتًا', 'Good, hold still')
                    : face === 'found'
                      ? tr('اقترب قليلًا وحسّن الإضاءة', 'Move a bit closer')
                      : tr('جاري البحث عن الوجه...', 'Looking for your face...')}
            </span>
          </div>

          {/* progress dots (enroll) */}
          {mode === 'enroll' && phase !== 'error' && (
            <div className="absolute inset-x-0 bottom-3 flex items-center justify-center gap-1.5">
              {[0, 1, 2].map((i) => (
                <span key={i} className={`h-1.5 w-6 rounded-full transition-colors ${i < progress ? 'bg-teal-400 dark:bg-white/10 dark:border dark:border-border' : 'bg-white/30'}`} />
              ))}
            </div>
          )}

          {/* error overlay */}
          {phase === 'error' && error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/80 px-5 text-center">
              <p className="text-sm font-medium leading-relaxed text-white">{error.text}</p>
              {error.retry && (
                <button
                  onClick={() => setAttempt((a) => a + 1)}
                  className="inline-flex items-center gap-2 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white transition-all hover:bg-sky-700 active:scale-[0.97] dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
                >
                  <RotateCcw className="h-4 w-4" />
                  {tr('حاول مرة أخرى', 'Try again')}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="space-y-3 px-4 pb-4 pt-3">
          <p className="min-h-[2.5rem] text-center text-sm font-medium leading-relaxed text-foreground">
            {phase === 'error' ? tr('يمكنك الإغلاق أو المحاولة مرة أخرى', 'You can close or try again') : msg}
          </p>
          <div className="flex items-center gap-2">
            <button
              onClick={close}
              className="flex-1 rounded-xl border bg-background px-4 py-2.5 text-sm font-semibold text-foreground transition-colors hover:bg-muted"
            >
              {tr('إلغاء', 'Cancel')}
            </button>
            {phase === 'error' && error?.retry && (
              <button
                onClick={() => setAttempt((a) => a + 1)}
                className="flex-1 rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white transition-all hover:bg-sky-700 active:scale-[0.97] dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
              >
                {tr('إعادة المحاولة', 'Retry')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
