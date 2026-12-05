'use client';

/**
 * DEV ONLY — fake-data preview of platform modals so their layout can be checked
 * at phone widths. Nothing here talks to Supabase; the route returns null in a
 * production build.
 *
 * Query params:
 *   screen=avatar | confirm
 *   frame=WxH (renders the screen inside a phone-sized iframe)
 */

import { useEffect, useRef, useState } from 'react';
import AvatarCropDialog from '@/components/shared/avatar-crop-dialog';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { useLocaleStore } from '@/i18n/locale-store';

function ConfirmDemo() {
  const { confirmDialog, confirm } = useConfirmDialog();
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    void confirm({
      title: 'حذف الملف نهائيًا',
      description: 'هيتشال الملف من كل الأماكن ومش هينفع ترجعه.',
      requireText: 'حذف',
      confirmLabel: 'حذف',
      cancelLabel: 'تراجع',
      variant: 'destructive',
    });
  }, [confirm]);
  return <>{confirmDialog}</>;
}

export default function ModalPreviewPage() {
  const [flags, setFlags] = useState<null | { screen: string; frame: string | null }>(null);
  const [file, setFile] = useState<File | null>(null);

  useEffect(() => {
    useLocaleStore.getState().setLocale('ar');
    const params = new URLSearchParams(window.location.search);
    setFlags({ screen: params.get('screen') ?? 'avatar', frame: params.get('frame') });
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 700;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createLinearGradient(0, 0, 900, 700);
      grad.addColorStop(0, '#0284c7');
      grad.addColorStop(1, '#0d9488');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 900, 700);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 80px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('صورة تجريبية', 450, 380);
    }
    canvas.toBlob((blob) => {
      if (blob) setFile(new File([blob], 'demo.jpg', { type: 'image/jpeg' }));
    }, 'image/jpeg', 0.9);
  }, []);

  if (process.env.NODE_ENV === 'production') return null;
  if (!flags) return <div className="min-h-screen bg-slate-100" />;

  if (flags.frame) {
    const inner = new URLSearchParams(window.location.search);
    inner.delete('frame');
    inner.set('embedded', '1');
    const [fw, fh] = flags.frame.split('x');
    const frameW = Number(fw) || 390;
    const frameH = Number(fh) || 844;
    return (
      <div dir="ltr" style={{ position: 'fixed', top: 0, left: 0, width: frameW, height: frameH, overflow: 'hidden' }}>
        <iframe src={`/dev/modal-preview?${inner.toString()}`} title="preview" style={{ width: frameW, height: frameH, border: 0, display: 'block' }} />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 p-4" dir="rtl">
      <style>{`nextjs-portal,[data-nextjs-toast],[data-nextjs-dev-tools-button]{display:none!important}
        *,*::before,*::after{animation:none!important;transition:none!important}`}</style>
      {flags.screen === 'avatar' && (
        <AvatarCropDialog file={file} onCancel={() => undefined} onConfirm={() => undefined} />
      )}
      {flags.screen === 'confirm' && <ConfirmDemo />}
    </div>
  );
}
