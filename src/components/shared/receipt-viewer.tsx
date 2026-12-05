'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Loader2, Share2 } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { getCachedAuthHeaders } from '@/lib/client-auth';

type Lang = 'ar' | 'en';

function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return !!cap?.isNativePlatform?.();
}

/**
 * Receipt viewer that works on the web AND inside the Capacitor APK.
 * - Web: opens the PDF in a new tab (browser PDF viewer).
 * - APK (Android WebView cannot open blob PDFs / downloads): renders the pages
 *   with pdf.js into an in-app dialog. No native plugin needed.
 * Returns { open, viewer } — render `viewer` once next to the button.
 */
export function useReceiptViewer() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lang, setLang] = useState<Lang>('ar');
  const [title, setTitle] = useState<string | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const bufRef = useRef<ArrayBuffer | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);

  const renderPdf = useCallback(async () => {
    const host = hostRef.current;
    const buf = bufRef.current;
    if (!host || !buf) return;
    host.innerHTML = '';
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
    // disableFontFace: FontFace API is unreliable in the Android WebView.
    // standardFontDataUrl: real metrics for non-embedded standard fonts (the Helvetica
    // wordmark), otherwise pdf.js substitutes garbage advances ("A ttenD o" stretched).
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf.slice(0)), disableFontFace: true, useSystemFonts: false, standardFontDataUrl: '/standard_fonts/' }).promise;
    const width = Math.max(host.clientWidth, 280);
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const scale = (width / base.width) * (window.devicePixelRatio || 1);
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = vp.width;
      canvas.height = vp.height;
      canvas.style.width = '100%';
      canvas.style.height = 'auto';
      canvas.className = 'border rounded-md bg-white';
      host.appendChild(canvas);
      await page.render({ canvas, viewport: vp }).promise;
    }
  }, []);

  useEffect(() => {
    if (!dialogOpen || loading || !bufRef.current) return;
    const id = setTimeout(() => { renderPdf().catch(() => toast.error(lang === 'en' ? 'Could not display the receipt' : 'تعذّر عرض الإيصال')); }, 50);
    return () => clearTimeout(id);
  }, [dialogOpen, loading, renderPdf, lang]);

  /**
   * `opts.appendLang` defaults to true (a receipt path); pass false when the URL
   * already carries its own query string. `opts.title` replaces «الإيصال».
   */
  const open = useCallback(async (path: string, l: Lang, opts?: { appendLang?: boolean; title?: string }) => {
    const native = isNativeApp();
    setTitle(opts?.title ?? null);
    const win = !native && typeof window !== 'undefined' ? window.open('', '_blank') : null;
    setLang(l);
    if (native) { setLoading(true); setDialogOpen(true); }
    try {
      const reqUrl = opts?.appendLang === false ? path : `${path}?lang=${l}`;
      const res = await fetch(reqUrl, { headers: await getCachedAuthHeaders() });
      if (!res.ok) {
        let msg: string | undefined;
        try { msg = (await res.json())?.error; } catch { /* ignore */ }
        win?.close();
        if (native) setDialogOpen(false);
        toast.error(msg || (l === 'en' ? 'Could not open the receipt' : 'تعذّر فتح الإيصال'));
        return;
      }
      const buf = await res.arrayBuffer();
      const url = URL.createObjectURL(new Blob([buf], { type: 'application/pdf' }));
      if (native) {
        bufRef.current = buf;
        setBlobUrl((old) => { if (old) URL.revokeObjectURL(old); return url; });
        setLoading(false);
      } else if (win) {
        win.location.href = url;
        setTimeout(() => URL.revokeObjectURL(url), 120_000);
      } else {
        const a = document.createElement('a');
        a.href = url; a.download = 'receipt.pdf'; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 120_000);
      }
    } catch {
      win?.close();
      if (native) { setDialogOpen(false); setLoading(false); }
      toast.error(l === 'en' ? 'Could not open the receipt' : 'تعذّر فتح الإيصال');
    }
  }, []);

  type NativeFiles = { saveFile?: (b64: string, name: string, mime: string) => boolean; shareFile?: (b64: string, name: string, mime: string) => boolean };
  const nativeFiles = (): NativeFiles | undefined =>
    typeof window !== 'undefined' ? (window as unknown as { AttendoNative?: NativeFiles }).AttendoNative : undefined;
  const toB64 = (buf: ArrayBuffer) => {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  const hasNativeSave = typeof window !== 'undefined' && typeof nativeFiles()?.saveFile === 'function';
  const hasNativeShare = typeof window !== 'undefined' && typeof nativeFiles()?.shareFile === 'function';
  const nativeSend = (kind: 'saveFile' | 'shareFile') => {
    const buf = bufRef.current;
    const fn = nativeFiles()?.[kind];
    if (!buf || !fn) return;
    let ok = false;
    try { ok = !!fn.call(nativeFiles(), toB64(buf), `attendo-receipt-${Date.now()}.pdf`, 'application/pdf'); } catch { ok = false; }
    if (!ok) toast.error(lang === 'en' ? 'Could not save the receipt' : 'تعذّر حفظ الإيصال');
  };

  const viewer = (
    <Dialog open={dialogOpen} onOpenChange={(o) => { setDialogOpen(o); if (!o) bufRef.current = null; }}>
      <DialogContent className="max-w-lg h-[90vh] max-h-[90vh] overflow-hidden p-3 flex flex-col gap-2" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
        {/* Fixed header; only the receipt body scrolls; the action buttons stay pinned to the bottom. */}
        <DialogHeader className="shrink-0">
          <DialogTitle>{title ?? (lang === 'en' ? 'Receipt' : 'الإيصال')}</DialogTitle>
        </DialogHeader>
        {loading && <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>}
        <div ref={hostRef} className="space-y-2 flex-1 min-h-0 overflow-y-auto" />
        {!loading && blobUrl && (
          <div className="flex flex-wrap gap-2 shrink-0 border-t pt-2">
            {hasNativeSave ? (
              <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => nativeSend('saveFile')}>
                <Download className="h-3.5 w-3.5" />{lang === 'en' ? 'Download' : 'تنزيل'}
              </Button>
            ) : (
              <Button asChild variant="outline" size="sm" className="gap-1.5">
                <a href={blobUrl} download="receipt.pdf"><Download className="h-3.5 w-3.5" />{lang === 'en' ? 'Download' : 'تنزيل'}</a>
              </Button>
            )}
            {hasNativeShare && (
              <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => nativeSend('shareFile')}>
                <Share2 className="h-3.5 w-3.5" />{lang === 'en' ? 'Share / Print' : 'مشاركة / طباعة'}
              </Button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );

  return { open, viewer };
}
