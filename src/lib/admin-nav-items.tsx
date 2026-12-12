import type { ReactNode } from 'react';
import {
  Activity, Ban, Bell, BookOpen, Building2, ClipboardList, Database, DollarSign, Download,
  Eye, FileText, LayoutDashboard, Megaphone, MessageCircle, Monitor, PartyPopper, Send,
  Settings, ShieldAlert, Target, TrendingUp, Users, Wallet,
} from 'lucide-react';

export type AdminNavItemDef = {
  id: string;
  labelKey: string;
  icon: ReactNode;
  superadminOnly?: boolean;
};

/**
 * The admin's sections, in the order the sidebar shows them. Lives here rather than
 * inside the dashboard so the profile page can render the same menu: without it the
 * sidebar opened with an empty list and the drawer painted as a blank column.
 */
export const adminNavItemDefs: AdminNavItemDef[] = [
  { id: 'dashboard', labelKey: 'nav.dashboard', icon: <LayoutDashboard className="h-5 w-5" /> },
  { id: 'users', labelKey: 'nav.users', icon: <Users className="h-5 w-5" /> },
  { id: 'subjects', labelKey: 'nav.subjects', icon: <BookOpen className="h-5 w-5" /> },
  { id: 'announcements', labelKey: 'nav.announcements', icon: <Megaphone className="h-5 w-5" /> },
  { id: 'platformAnnouncements', labelKey: 'nav.platformAnnouncements', icon: <PartyPopper className="h-5 w-5" /> },
  { id: 'banned', labelKey: 'nav.banned', icon: <Ban className="h-5 w-5" /> },
  { id: 'performanceTracking', labelKey: 'nav.performanceTracking', icon: <Activity className="h-5 w-5" /> },
  { id: 'visits', labelKey: 'nav.visits', icon: <Eye className="h-5 w-5" /> },
  { id: 'complaints', labelKey: 'nav.complaints', icon: <ShieldAlert className="h-5 w-5" /> },
  { id: 'reports', labelKey: 'nav.reports', icon: <TrendingUp className="h-5 w-5" /> },
  { id: 'notifications', labelKey: 'nav.notifications', icon: <Bell className="h-5 w-5" /> },
  { id: 'goals', labelKey: 'nav.goals', icon: <Target className="h-5 w-5" /> },
  { id: 'chat', labelKey: 'nav.chat', icon: <MessageCircle className="h-5 w-5" /> },
  { id: 'settings', labelKey: 'nav.settings', icon: <Settings className="h-5 w-5" /> },
  { id: 'financialManagement', labelKey: 'nav.financialManagement', icon: <DollarSign className="h-5 w-5" /> },
  { id: 'institution', labelKey: 'nav.institution', icon: <Building2 className="h-5 w-5" />, superadminOnly: true },
  { id: 'dataManagement', labelKey: 'nav.dataManagement', icon: <Database className="h-5 w-5" />, superadminOnly: true },
  { id: 'paidServices', labelKey: 'nav.paidServices', icon: <Wallet className="h-5 w-5" /> },
  { id: 'pendingEnrollments', labelKey: 'nav.pendingEnrollments', icon: <ClipboardList className="h-5 w-5" /> },
  { id: 'guardians', labelKey: 'nav.guardians', icon: <Users className="h-5 w-5" /> },
  { id: 'sendNotification', labelKey: 'nav.sendNotification', icon: <Send className="h-5 w-5" /> },
  { id: 'legalPolicies', labelKey: 'nav.legalPolicies', icon: <FileText className="h-5 w-5" />, superadminOnly: true },
  { id: 'auditLog', labelKey: 'nav.auditLog', icon: <ClipboardList className="h-5 w-5" />, superadminOnly: true },
  { id: 'sharedLabs', labelKey: 'nav.sharedLabs', icon: <Monitor className="h-5 w-5" />, superadminOnly: true },
];

/** The same list with labels resolved and the superadmin-only entries filtered. */
export function buildAdminNavItems(
  t: (key: string) => string,
  role: string | null | undefined,
): { id: string; label: string; icon: ReactNode }[] {
  return adminNavItemDefs
    .filter((item) => !item.superadminOnly || role === 'superadmin')
    .map((item) => ({ id: item.id, label: t(item.labelKey), icon: item.icon }));
}
