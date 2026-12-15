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
// Set before the first render on both server and client: the platform's default is English, his
// screens are Arabic, and switching the locale in an effect would make the two renders disagree.
useLocaleStore.getState().setLocale('ar');

export default function SidebarHarness({ role }: { role: 'student' | 'teacher' }) {
  const [section, setSection] = useState('coins');
  useEffect(() => {
    // `?drawer=1` opens the mobile drawer, so a phone screenshot can show either the menu or the page.
    if (new URLSearchParams(window.location.search).get('drawer') === '1') {
      useAppStore.getState().setSidebarOpen(true);
    }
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
