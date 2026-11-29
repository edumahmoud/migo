import type { Metadata } from 'next';
import DownloadPage from '@/components/download/download-page';

export const metadata: Metadata = {
  title: 'تحميل التطبيق | AttenDo',
  description: 'حمّل تطبيق AttenDo لأندرويد أو ثبّته على جهازك كتطبيق ويب (PWA)',
};

export default function Page() {
  return <DownloadPage />;
}
