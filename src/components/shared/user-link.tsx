'use client';

import UserAvatar, { getRoleLabel, getTitleLabel } from '@/components/shared/user-avatar';
import { useAppStore } from '@/stores/app-store';
import { useTranslations } from '@/i18n/use-translations';

interface UserLinkProps {
  userId: string;
  name: string;
  username?: string | null;
  avatarUrl?: string | null;
  role?: string;
  gender?: string | null;
  titleId?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  showAvatar?: boolean;
  showRole?: boolean;
  showUsername?: boolean;
  className?: string;
}

function getRoleBadgeColor(role: string): string {
  switch (role) {
    case 'superadmin':
      return 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-foreground';
    case 'admin':
      return 'bg-sky-100 text-sky-800 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground';
    case 'teacher':
      return 'bg-sky-100 text-sky-800 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground';
    case 'student':
      return 'bg-sky-100 text-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground';
    default:
      return 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-500';
  }
}

export default function UserLink({
  userId,
  name,
  username,
  avatarUrl,
  role,
  gender,
  titleId,
  size = 'sm',
  showAvatar = true,
  showRole = true,
  showUsername = false,
  className = '',
}: UserLinkProps) {
  const { openProfile } = useAppStore();
  const { t } = useTranslations('profile');
  const { t: tc } = useTranslations('common');

  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    openProfile(userId);
  };

  const roleLabel = role ? getRoleLabel(role, gender, titleId, t) : null;
  const titleLabel = role === 'teacher' ? getTitleLabel(titleId, gender, t) : null;

  return (
    <button
      type="button"
      onClick={handleClick}
      className={`inline-flex items-center gap-1.5 hover:bg-muted/50 rounded-md px-1 py-0.5 -mx-1 -my-0.5 transition-colors cursor-pointer group ${className}`}
      title={t('viewProfileOf', { name })}
    >
      {showAvatar && (
        <UserAvatar name={name} avatarUrl={avatarUrl} size={size} />
      )}
      <span className="flex flex-col items-start min-w-0">
        <span className="flex items-center gap-1 truncate max-w-[200px]">
          <span className="text-sm font-medium text-foreground group-hover:text-sky-700 transition-colors truncate dark:group-hover:text-sky-300">
            {titleLabel && <span className="text-sky-700 dark:text-foreground me-0.5 text-xs font-normal">{titleLabel}</span>}
            {name}
          </span>
          {showRole && roleLabel && role && (
            <span className={`shrink-0 inline-flex items-center rounded-md px-1.5 py-0 text-[9px] font-bold leading-4 ${getRoleBadgeColor(role)}`}>
              {roleLabel}
            </span>
          )}
        </span>
        {showUsername && username && (
          <span className="text-[10px] text-muted-foreground font-normal truncate max-w-[150px]" dir="ltr">
            @{username}
          </span>
        )}
      </span>
    </button>
  );
}
