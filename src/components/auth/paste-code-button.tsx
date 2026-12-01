'use client';

import { useState } from 'react';
import { ClipboardPaste } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { extractSixDigitCode, pasteCodeFromClipboard } from '@/lib/clipboard-code';

const MSG = {
  noCode: 'لا يوجد في الحافظة رمز مؤلف من 6 أرقام. انسخ الرمز ثم أعد المحاولة.',
  manual: 'تعذّرت قراءة الحافظة تلقائياً على هذا الجهاز. المس الحقل أدناه مطولاً ثم اختر «لصق».',
  badPaste: 'المحتوى الملصوق لا يتضمن رمزاً مؤلفاً من 6 أرقام.',
};

/**
 * "Paste code" button. When the app/browser refuses to let the page read the clipboard (the Android
 * WebView does), it opens a small field instead: pasting INTO a field is always allowed, because the
 * paste is the user's own action.
 */
export function PasteCodeButton({ onCode, disabled, className }: { onCode: (code: string) => void; disabled?: boolean; className?: string }) {
  const [manual, setManual] = useState(false);

  const tryPaste = (raw: string) => {
    const c = extractSixDigitCode(raw);
    if (c) { setManual(false); onCode(c); } else toast.error(MSG.badPaste);
  };

  return (
    <div className="flex flex-col items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        className={className ?? 'h-9 gap-1.5 rounded-full border-sky-200 px-4 text-xs text-sky-800 hover:bg-sky-50'}
        onClick={async () => {
          const r = await pasteCodeFromClipboard();
          if ('code' in r) { setManual(false); onCode(r.code); return; }
          if (r.error === 'nocode') { toast.error(MSG.noCode); return; }
          setManual(true);
          toast.message(MSG.manual);
        }}
      >
        <ClipboardPaste className="h-4 w-4" />
        لصق الرمز
      </Button>
      {manual && (
        <Input
          autoFocus
          dir="ltr"
          inputMode="text"
          autoComplete="off"
          disabled={disabled}
          placeholder="الصق الرمز هنا"
          className="h-10 max-w-[220px] text-center"
          onPaste={(e) => { e.preventDefault(); tryPaste(e.clipboardData.getData('text')); }}
          onChange={(e) => { const c = extractSixDigitCode(e.target.value); if (c) tryPaste(c); }}
        />
      )}
    </div>
  );
}
