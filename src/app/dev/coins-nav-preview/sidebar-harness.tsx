'use client';

import { useEffect, useState } from 'react';
import AppSidebar from '@/components/shared/app-sidebar';
import { useAppStore } from '@/stores/app-store';
import { useLocaleStore } from '@/i18n/locale-store';

/**
 * The app's own sidebar, mounted on its own for the navigation preview.
 *
 * Nothing here re-implements the menu: the Coins entry comes from the same `studentNavItems` /
 * `teacherNavItems` lists the app uses and sits where it sits in the app. The enablement gate reads
 * `/api/coins/status`, which needs a session this fixture page does not have, so the harness passes
 * the override — the item you see is the one a signed-in user sees when COINS_ENABLED is on.
 */
export default function SidebarHarness({ role }: { role: 'student' | 'teacher' }) {
  const [section, setSection] = useState('coins');
  useEffect(() => {
    // Open the drawer so a phone-width screenshot shows the menu rather than an empty margin.
    useAppStore.getState().setSidebarOpen(true);
    // The platform's own default is English; his screens are Arabic, so the preview is Arabic too.
    useLocaleStore.getState().setLocale('ar');
  }, []);
  return (
    <AppSidebar
      role={role}
      activeSection={section}
      onSectionChange={setSection}
      coinsEnabledOverride
    />
  );
}
