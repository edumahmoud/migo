'use client';

import { useState } from 'react';
import { LifeBuoy, Download, Loader2, Send } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useTranslations } from '@/i18n/use-translations';

const CATEGORIES = ['Question', 'Bug', 'Payment', 'Account'] as const;

/** Support request (goes to the admin reports inbox) + personal data export. */
export function SupportDataCard() {
  const { t } = useTranslations();
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('Question');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [exporting, setExporting] = useState(false);

  const send = async () => {
    const text = message.trim();
    if (text.length < 10) return toast.error(t('supportCenter.tooShort'));
    setSending(true);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_type: 'support', reason: `support_${category.toLowerCase()}`, description: text }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error || 'failed');
      toast.success(t('supportCenter.sent'));
      setMessage('');
    } catch (e) {
      toast.error(e instanceof Error && e.message !== 'failed' ? e.message : t('supportCenter.failed'));
    } finally {
      setSending(false);
    }
  };

  const exportData = async () => {
    setExporting(true);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/auth/export-data', { headers });
      if (!res.ok) {
        let serverMessage = '';
        try { serverMessage = (await res.clone().json())?.error || ''; } catch { /* not JSON */ }
        throw new Error(serverMessage || 'failed');
      }
      const blob = await res.blob();
      const name = 'my-data.zip';
      // Android app: blob downloads don't work inside the WebView, so hand the bytes (base64) to the native bridge.
      type NativeStatus = { ok?: boolean; where?: string; error?: string };
      type NativeFiles = {
        saveFile?: (b64: string, n: string, m: string) => boolean;
        shareFile?: (b64: string, n: string, m: string) => boolean;
        saveFileResult?: (b64: string, n: string, m: string) => string;
        shareFileResult?: (b64: string, n: string, m: string) => string;
        appVersion?: () => string;
      };
      const native = (window as unknown as { AttendoNative?: NativeFiles }).AttendoNative;
      if (native && (typeof native.saveFile === 'function' || typeof native.saveFileResult === 'function')) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const b64 = btoa(bin);
        const read = (raw: string): NativeStatus => { try { return JSON.parse(raw) as NativeStatus; } catch { return {}; } };
        let saved = false;
        let reason = '';
        if (typeof native.saveFileResult === 'function') {
          try { const r = read(native.saveFileResult(b64, name, 'application/zip')); saved = !!r.ok; reason = r.error || ''; } catch (e) { reason = e instanceof Error ? e.message : 'fail'; }
        }
        if (!saved && typeof native.saveFile === 'function') {
          try { saved = !!native.saveFile(b64, name, 'application/zip'); } catch { saved = false; }
        }
        if (!saved && typeof native.shareFileResult === 'function') {
          try { const r = read(native.shareFileResult(b64, name, 'application/zip')); saved = !!r.ok; if (!saved && r.error) reason = r.error; } catch { saved = false; }
        }
        if (!saved && typeof native.shareFile === 'function') {
          try { saved = !!native.shareFile(b64, name, 'application/zip'); } catch { saved = false; }
        }
        if (!saved) {
          let version = '';
          try { version = native.appVersion ? (native.appVersion() || '') : ''; } catch { version = ''; }
          const detail = [reason, version ? `v${version}` : ''].filter(Boolean).join(' | ');
          throw new Error(detail ? `${t('supportCenter.exportSaveFailed')} (${detail})` : t('supportCenter.exportSaveFailed'));
        }
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) {
      toast.error(e instanceof Error && e.message !== 'failed' ? e.message : t('supportCenter.exportFailed'));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <LifeBuoy className="h-5 w-5 text-sky-600 dark:text-foreground" />
        <h3 className="font-bold text-foreground">{t('supportCenter.title')}</h3>
      </div>
      <p className="text-sm text-muted-foreground">{t('supportCenter.desc')}</p>

      <div className="space-y-2">
        <Label>{t('supportCenter.category')}</Label>
        <div className="flex flex-wrap gap-2">
          {CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCategory(c)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                category === c ? 'border-sky-500 bg-sky-50 text-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground' : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              {t(`supportCenter.cat${c}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="support-message">{t('supportCenter.message')}</Label>
        <Textarea
          id="support-message"
          value={message}
          maxLength={1500}
          rows={4}
          onChange={(e) => setMessage(e.target.value)}
          placeholder={t('supportCenter.placeholder')}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={send} disabled={sending} className="gap-2">
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          {t('supportCenter.send')}
        </Button>
        <Button variant="outline" onClick={exportData} disabled={exporting} className="gap-2">
          {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          {exporting ? t('supportCenter.exporting') : t('supportCenter.export')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('supportCenter.exportHint')}</p>
    </div>
  );
}
