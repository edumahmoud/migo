import { notFound } from 'next/navigation';
import CoinsDialogPreviewClient from './preview-client';

/**
 * Local visual check for the coins refusal dialog, with fixture numbers.
 *
 * Development only: it 404s anywhere else, so it can never be reached on a deployed build. The
 * numbers shown here are examples — the real ones come from the server's 402 at the moment of
 * refusal.
 */
export default function CoinsDialogPreviewPage() {
  if (process.env.NODE_ENV === 'production' && process.env.COINS_PREVIEW_LOCAL !== 'true') notFound();

  return <CoinsDialogPreviewClient />;
}
