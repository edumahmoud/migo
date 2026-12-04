'use client';

/**
 * useConfirmDialog — Reusable hook that replaces native `window.confirm()`
 * with a proper AlertDialog (radix-ui based).
 *
 * Usage:
 *   const { confirmDialog, confirm } = useConfirmDialog();
 *
 *   // Trigger a confirmation:
 *   const ok = await confirm({
 *     title: 'تأكيد الإلغاء',
 *     description: 'هل أنت متأكد من إلغاء هذا الطلب؟',
 *     confirmLabel: 'إلغاء',
 *     cancelLabel: 'تراجع',
 *     variant: 'destructive',
 *   });
 *   if (!ok) return;
 *
 *   // Render the dialog (place at the end of your component):
 *   {confirmDialog}
 *
 * The dialog is stateless from the caller's perspective — `confirm()`
 * returns a Promise<boolean> that resolves when the user clicks
 * "confirm" (true) or "cancel" / outside-click (false).
 */

import { useState, useCallback, useRef, useEffect } from 'react';
import { useTranslations } from '@/i18n/use-translations';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { isConfirmTextValid } from '@/lib/confirm-text';

interface ConfirmOptions {
  title: string;
  description?: string;
  /** Optional key/value rows shown in a box under the description. */
  details?: Array<{ label: string; value: string; strong?: boolean }>;
  /**
   * When set, the dialog shows an input and the confirm button stays disabled
   * until the user types this exact word. Use it for destructive actions.
   */
  requireText?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'default' | 'destructive';
}

export function useConfirmDialog() {
  const { t } = useTranslations();
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<ConfirmOptions>({
    title: '',
  });
  const resolveRef = useRef<((value: boolean) => void) | null>(null);
  const [typed, setTyped] = useState('');

  const confirm = useCallback((opts: ConfirmOptions): Promise<boolean> => {
    setOptions(opts);
    setTyped('');
    setOpen(true);
    return new Promise<boolean>((resolve) => {
      resolveRef.current = resolve;
    });
  }, []);

  const handleConfirm = useCallback(() => {
    setOpen(false);
    resolveRef.current?.(true);
    resolveRef.current = null;
  }, []);

  const handleCancel = useCallback(() => {
    setOpen(false);
    resolveRef.current?.(false);
    resolveRef.current = null;
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      resolveRef.current = null;
    };
  }, []);

  const confirmDialog = (
    <AlertDialog open={open} onOpenChange={(v) => { if (!v) handleCancel(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{options.title}</AlertDialogTitle>
          {options.description && (
            <AlertDialogDescription>{options.description}</AlertDialogDescription>
          )}
          {options.details && options.details.length > 0 && (
            <div className="mt-3 space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
              {options.details.map((row) => (
                <div key={row.label} className="flex items-start justify-between gap-4">
                  <span className="text-muted-foreground">{row.label}</span>
                  <span className={row.strong ? 'text-base font-bold' : 'font-medium'} dir="auto">{row.value}</span>
                </div>
              ))}
            </div>
          )}
          {options.requireText && (
            <div className="mt-3 space-y-1.5">
              <Label htmlFor="confirm-typed-text" className="text-xs text-muted-foreground">
                {t('common.typeToConfirm', { word: options.requireText })}
              </Label>
              <Input
                id="confirm-typed-text"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && isConfirmTextValid(typed, options.requireText)) handleConfirm();
                }}
                placeholder={options.requireText}
                dir="ltr"
                autoFocus
                autoComplete="off"
                className="font-mono"
              />
            </div>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={handleCancel}>
            {options.cancelLabel || t('common.back')}
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              if (!isConfirmTextValid(typed, options.requireText)) {
                e.preventDefault();
                return;
              }
              handleConfirm();
            }}
            disabled={!isConfirmTextValid(typed, options.requireText)}
            className={options.variant === 'destructive'
              ? 'bg-red-600 text-white hover:bg-red-700'
              : undefined
            }
          >
            {options.confirmLabel || t('common.confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { confirmDialog, confirm };
}
