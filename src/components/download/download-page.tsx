'use client';

import { useEffect, useState } from 'react';
import { Download, Smartphone, Globe } from 'lucide-react';

interface InstallEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Public download page: the tracked Android APK link, and install help for the web app (PWA) on any device. */
export default function DownloadPage() {
  const [prompt, setPrompt] = useState<InstallEvent | null>(null);
  const [os, setOs] = useState<'ios' | 'android' | 'other'>('other');
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    const ua = navigator.userAgent;
    if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) setOs('ios');
    else if (/Android/i.test(ua)) setOs('android');
    const h = (e: Event) => { e.preventDefault(); setPrompt(e as InstallEvent); };
    window.addEventListener('beforeinstallprompt', h);
    const done = () => setInstalled(true);
    window.addEventListener('appinstalled', done);
    return () => { window.removeEventListener('beforeinstallprompt', h); window.removeEventListener('appinstalled', done); };
  }, []);

  return (
    <main dir="rtl" className="mx-auto flex min-h-screen max-w-xl flex-col gap-5 px-4 py-10">
      <header className="text-center">
        <h1 className="text-2xl font-bold">حمّل تطبيق AttenDo</h1>
        <p className="mt-2 text-sm text-muted-foreground">اختر الطريقة المناسبة لجهازك.</p>
      </header>

      <section className="rounded-2xl border bg-card p-5 shadow-sm">
        <div className="mb-2 flex items-center gap-2 text-lg font-semibold"><Smartphone className="h-5 w-5" />تطبيق أندرويد (APK)</div>
        <p className="mb-4 text-sm text-muted-foreground">
          بعد التحميل افتح الملف وثبّته. لو طلب الجهاز السماح بالتثبيت من هذا المصدر فعّل الخيار مرة واحدة. التحديثات بعد ذلك تتم من داخل التطبيق.
        </p>
        <a
          href="/download/apk"
          className={`inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold ${os === 'ios' ? 'border bg-muted text-foreground' : 'bg-primary text-primary-foreground'}`}
        >
          <Download className="h-4 w-4" />تحميل ملف APK
        </a>
        {os === 'ios' && <p className="mt-2 text-xs text-muted-foreground">ملف APK لأجهزة أندرويد فقط. على الآيفون استخدم التثبيت كتطبيق ويب بالأسفل.</p>}
      </section>

      <section className="rounded-2xl border bg-card p-5 shadow-sm">
        <div className="mb-2 flex items-center gap-2 text-lg font-semibold"><Globe className="h-5 w-5" />تطبيق ويب (PWA)</div>
        <p className="mb-4 text-sm text-muted-foreground">يعمل على أي جهاز (آيفون، أندرويد، ويندوز، ماك) بدون ملف تثبيت.</p>
        {installed ? (
          <p className="text-sm font-medium text-emerald-600 dark:text-emerald-300">تم التثبيت. افتح التطبيق من شاشتك الرئيسية.</p>
        ) : prompt ? (
          <button
            type="button"
            onClick={async () => { try { await prompt.prompt(); await prompt.userChoice; } catch { /* ignore */ } setPrompt(null); }}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground"
          >
            <Download className="h-4 w-4" />تثبيت التطبيق
          </button>
        ) : os === 'ios' ? (
          <ol className="list-decimal space-y-1 pe-5 text-sm">
            <li>افتح هذه الصفحة في Safari.</li>
            <li>اضغط زر المشاركة.</li>
            <li>اختر «إضافة إلى الشاشة الرئيسية».</li>
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">
            من متصفح Chrome أو Edge اضغط على أيقونة التثبيت في شريط العنوان، أو من قائمة المتصفح اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».
          </p>
        )}
      </section>

      <p className="text-center text-xs text-muted-foreground"><a href="/" className="underline">العودة للموقع</a></p>
    </main>
  );
}
