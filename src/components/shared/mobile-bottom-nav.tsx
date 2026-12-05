'use client';

import { motion, AnimatePresence } from 'framer-motion';
import {
  LayoutDashboard,
  BookOpen,
  MessageCircle,
  Bell,
  Menu,
  Users,
  FolderOpen,
  TrendingUp,
} from 'lucide-react';
import { useIsMobile } from '@/hooks/use-mobile';
import { useAppStore } from '@/stores/app-store';
import { useTranslations } from '@/i18n/use-translations';

// -------------------------------------------------------
// Types
// -------------------------------------------------------
interface MobileBottomNavProps {
  role: 'student' | 'teacher' | 'admin' | 'superadmin';
  activeSection: string;
  onSectionChange: (section: string) => void;
  onToggleSidebar: () => void;
}

interface BottomNavItem {
  id: string;
  labelKey: string;
  icon: React.ReactNode;
  isMore?: boolean;
}

// -------------------------------------------------------
// Navigation items per role (5 items each, using translation keys)
// -------------------------------------------------------
const studentNavItems: BottomNavItem[] = [
  { id: 'subjects', labelKey: 'nav.subjects', icon: <BookOpen className="h-5 w-5" /> },
  { id: 'notifications', labelKey: 'nav.notifications', icon: <Bell className="h-5 w-5" /> },
  { id: 'dashboard', labelKey: 'nav.dashboard', icon: <LayoutDashboard className="h-5 w-5" /> },
  { id: 'files', labelKey: 'nav.files', icon: <FolderOpen className="h-5 w-5" /> },
  { id: 'more', labelKey: 'nav.more', icon: <Menu className="h-5 w-5" />, isMore: true },
];

const teacherNavItems: BottomNavItem[] = [
  { id: 'subjects', labelKey: 'nav.subjects', icon: <BookOpen className="h-5 w-5" /> },
  { id: 'notifications', labelKey: 'nav.notifications', icon: <Bell className="h-5 w-5" /> },
  { id: 'dashboard', labelKey: 'nav.dashboard', icon: <LayoutDashboard className="h-5 w-5" /> },
  { id: 'files', labelKey: 'nav.files', icon: <FolderOpen className="h-5 w-5" /> },
  { id: 'more', labelKey: 'nav.more', icon: <Menu className="h-5 w-5" />, isMore: true },
];

const adminNavItems: BottomNavItem[] = [
  { id: 'users', labelKey: 'nav.users', icon: <Users className="h-5 w-5" /> },
  { id: 'notifications', labelKey: 'nav.notifications', icon: <Bell className="h-5 w-5" /> },
  { id: 'dashboard', labelKey: 'nav.dashboard', icon: <LayoutDashboard className="h-5 w-5" /> },
  { id: 'reports', labelKey: 'nav.reports', icon: <TrendingUp className="h-5 w-5" /> },
  { id: 'more', labelKey: 'nav.more', icon: <Menu className="h-5 w-5" />, isMore: true },
];

// -------------------------------------------------------
// Main exported component
// -------------------------------------------------------
export default function MobileBottomNav({
  role,
  activeSection,
  onSectionChange,
  onToggleSidebar,
}: MobileBottomNavProps) {
  const isMobile = useIsMobile();
  const { chatUnreadCount, reportsUnreadCount } = useAppStore();
  const { direction } = useTranslations();

  // Don't render on desktop
  if (!isMobile) return null;

  const navItems =
    role === 'admin' || role === 'superadmin'
      ? adminNavItems
      : role === 'teacher'
        ? teacherNavItems
        : studentNavItems;

  return (
    <nav
      className="fixed bottom-0 inset-x-0 z-40 bg-background/95 backdrop-blur-md border-t border-border dark:bg-card/95 dark:border-border"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      dir={direction}
    >
      <div className="flex items-center justify-around h-16 max-w-lg mx-auto px-1">
        {navItems.map((item, index) => {
          const isActive = !item.isMore && activeSection === item.id;
          const isCenter = index === 2; // Dashboard is always at index 2 (center)

          return (
            <BottomNavItemButton
              key={item.id}
              item={item}
              isActive={isActive}
              isCenter={isCenter}
              chatUnreadCount={chatUnreadCount}
              reportsUnreadCount={reportsUnreadCount}
              onSectionChange={onSectionChange}
              onToggleSidebar={onToggleSidebar}
              role={role}
            />
          );
        })}
      </div>
    </nav>
  );
}

// -------------------------------------------------------
// Individual nav item button
// -------------------------------------------------------
function BottomNavItemButton({
  item,
  isActive,
  isCenter,
  chatUnreadCount,
  reportsUnreadCount,
  onSectionChange,
  onToggleSidebar,
  role,
}: {
  item: BottomNavItem;
  isActive: boolean;
  isCenter?: boolean;
  chatUnreadCount: number;
  reportsUnreadCount: number;
  onSectionChange: (id: string) => void;
  onToggleSidebar: () => void;
  role?: string;
}) {
  const { t } = useTranslations();

  const handleClick = () => {
    if (item.isMore) {
      onToggleSidebar();
    } else {
      onSectionChange(item.id);
    }
  };

  return (
    <motion.button
      onClick={handleClick}
      className={`relative flex flex-col items-center flex-1 min-w-0 rounded-xl transition-colors duration-200 gap-0.5 py-1.5`}
      whileTap={{ scale: 0.9 }}
      aria-label={t(item.labelKey)}
      aria-current={isActive ? 'page' : undefined}
    >
      {/* Active background highlight — skip for center item (has its own circle) */}
      {!isCenter && (
        <AnimatePresence mode="wait">
          {isActive && (
            <motion.div
              layoutId="bottomNavActiveBg"
              className="absolute inset-0 rounded-xl bg-primary/10"
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            />
          )}
        </AnimatePresence>
      )}

      {/* Center: floating circle icon (absolute, raised above bar) */}
      {isCenter && (
        <span
          className={`absolute -top-6 z-10 flex items-center justify-center h-12 w-12 rounded-full shadow-lg transition-colors duration-200 ${
            isActive
              ? 'bg-primary text-primary-foreground shadow-primary/30 dark:bg-white/15 dark:backdrop-blur-md dark:border dark:border-border dark:text-foreground dark:shadow-none'
              : 'bg-muted text-muted-foreground shadow-black/10 dark:bg-white/5 dark:backdrop-blur-md dark:border dark:border-border dark:text-muted-foreground'
          }`}
        >
          {item.icon}
        </span>
      )}

      {/* Icon container for non-center items */}
      {!isCenter && (
        <span
          className={`relative z-10 transition-colors duration-200 ${
            isActive ? 'text-primary dark:text-foreground' : 'text-muted-foreground'
          }`}
        >
          {item.icon}

          {/* Chat unread badge */}
          {item.id === 'chat' && chatUnreadCount > 0 && (
            <motion.span
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0 }}
              className="absolute -top-1.5 -start-1.5 flex items-center justify-center rounded-full bg-amber-500 text-white font-bold h-4 min-w-4 text-[9px] px-1 leading-none shadow-sm dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border dark:text-foreground"
            >
              {chatUnreadCount > 99 ? '99+' : chatUnreadCount}
            </motion.span>
          )}
          {/* Reports unread badge — still available in sidebar */}
          {item.id === 'reports' && reportsUnreadCount > 0 && (
            <motion.span
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0 }}
              className="absolute -top-1.5 -start-1.5 flex items-center justify-center rounded-full bg-rose-500 text-white font-bold h-4 min-w-4 text-[9px] px-1 leading-none shadow-sm dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-200"
            >
              {reportsUnreadCount > 99 ? '99+' : reportsUnreadCount}
            </motion.span>
          )}
        </span>
      )}

      {/* Center: invisible spacer to keep label aligned with other items' labels */}
      {isCenter && <span className="h-5 w-5" aria-hidden="true" />}

      {/* Label */}
      <span
        className={`relative z-10 text-[10px] font-medium leading-tight transition-colors duration-200 ${
          isActive ? 'text-primary dark:text-foreground' : 'text-muted-foreground'
        }`}
      >
        {t(item.labelKey)}
      </span>

      {/* Active indicator dot — skip for center item */}
      {!isCenter && (
        <AnimatePresence mode="wait">
          {isActive && (
            <motion.div
              layoutId="bottomNavIndicator"
              className="absolute -bottom-0.5 h-1 w-1 rounded-full bg-primary dark:bg-foreground/60"
              initial={{ opacity: 0, scale: 0 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0 }}
              transition={{ type: 'spring', stiffness: 500, damping: 30 }}
            />
          )}
        </AnimatePresence>
      )}
    </motion.button>
  );
}
