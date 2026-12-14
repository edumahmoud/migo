import type { ReactNode } from 'react';
import { Activity, Ban, Bell, BookOpen, Building2, ClipboardList, Database, DollarSign, Download, Eye, FileText, LayoutDashboard, Megaphone, MessageCircle, Monitor, PartyPopper, Send, Settings, ShieldAlert, Target, TrendingUp, UserCog, Users, Wallet, MonitorSmartphone } from 'lucide-react';

export type AdminNavItemDef = {
  id: string;
  labelKey: string;
  icon: ReactNode;
  superadminOnly?: boolean;
  /** The capability an admin needs to see this section. Missing = every admin sees it. */
  capability?: string;
};

/**
 * The admin's sections, in the order the sidebar shows them. Lives here rather than
 * inside the dashboard so the profile page can render the same menu: without it the
 * sidebar opened with an empty list and the drawer painted as a blank column.
 */
export const adminNavItemDefs: AdminNavItemDef[] = [
  { id: 'dashboard', labelKey: 'nav.dashboard', icon: <LayoutDashboard className="h-5 w-5" />, capability: 'dashboard.read' },
  { id: 'users', labelKey: 'nav.users', icon: <Users className="h-5 w-5" />, capability: 'users.read' },
  { id: 'subjects', labelKey: 'nav.subjects', icon: <BookOpen className="h-5 w-5" />, capability: 'courses.read' },
  { id: 'announcements', labelKey: 'nav.announcements', icon: <Megaphone className="h-5 w-5" />, capability: 'announcements.send' },
  { id: 'platformAnnouncements', labelKey: 'nav.platformAnnouncements', icon: <PartyPopper className="h-5 w-5" />, capability: 'announcements.send' },
  { id: 'banned', labelKey: 'nav.banned', icon: <Ban className="h-5 w-5" />, capability: 'banned.manage' },
  { id: 'performanceTracking', labelKey: 'nav.performanceTracking', icon: <Activity className="h-5 w-5" />, capability: 'performance.read' },
  { id: 'visits', labelKey: 'nav.visits', icon: <Eye className="h-5 w-5" />, capability: 'visits.read' },
  { id: 'devices', labelKey: 'nav.devices', icon: <MonitorSmartphone className="h-5 w-5" />, capability: 'visits.read' },
  { id: 'complaints', labelKey: 'nav.complaints', icon: <ShieldAlert className="h-5 w-5" />, capability: 'complaints.read' },
  { id: 'reports', labelKey: 'nav.reports', icon: <TrendingUp className="h-5 w-5" />, capability: 'reports.read' },
  { id: 'notifications', labelKey: 'nav.notifications', icon: <Bell className="h-5 w-5" /> },
  { id: 'goals', labelKey: 'nav.goals', icon: <Target className="h-5 w-5" />, capability: 'goals.read' },
  { id: 'chat', labelKey: 'nav.chat', icon: <MessageCircle className="h-5 w-5" />, capability: 'chat.read' },
  { id: 'settings', labelKey: 'nav.settings', icon: <Settings className="h-5 w-5" />, capability: 'settings.edit' },
  { id: 'financialManagement', labelKey: 'nav.financialManagement', icon: <DollarSign className="h-5 w-5" />, capability: 'financials.read' },
  { id: 'institution', labelKey: 'nav.institution', icon: <Building2 className="h-5 w-5" />, superadminOnly: true },
  { id: 'dataManagement', labelKey: 'nav.dataManagement', icon: <Database className="h-5 w-5" />, superadminOnly: true },
  { id: 'paidServices', labelKey: 'nav.paidServices', icon: <Wallet className="h-5 w-5" />, capability: 'paid_services.manage' },
  { id: 'pendingEnrollments', labelKey: 'nav.pendingEnrollments', icon: <ClipboardList className="h-5 w-5" />, capability: 'pending_enrollments.manage' },
  { id: 'guardians', labelKey: 'nav.guardians', icon: <Users className="h-5 w-5" />, capability: 'guardians.manage' },
  { id: 'sendNotification', labelKey: 'nav.sendNotification', icon: <Send className="h-5 w-5" />, capability: 'announcements.send' },
  { id: 'legalPolicies', labelKey: 'nav.legalPolicies', icon: <FileText className="h-5 w-5" />, superadminOnly: true },
  { id: 'auditLog', labelKey: 'nav.auditLog', icon: <ClipboardList className="h-5 w-5" />, superadminOnly: true },
  { id: 'sharedLabs', labelKey: 'nav.sharedLabs', icon: <Monitor className="h-5 w-5" />, superadminOnly: true },
  { id: 'supervisorPermissions', labelKey: 'nav.supervisorPermissions', icon: <UserCog className="h-5 w-5" />, superadminOnly: true },
];

/** The same list with labels resolved and the superadmin-only entries filtered. */
export function buildAdminNavItems(
  t: (key: string) => string,
  role: string | null | undefined,
  capabilities?: string[] | null,
): { id: string; label: string; icon: ReactNode }[] {
  const held = new Set(capabilities ?? []);
  return adminNavItemDefs
    .filter((item) => !item.superadminOnly || role === 'superadmin')
    // A «مشرف» is an admin, and an admin sees a section only when they hold its capability. An
    // admin with no rows holds everything, so the API hands back the whole list for them; while
    // the set is still loading (null) the sidebar stays as it was rather than flashing empty.
    // The routes behind each section check the same name again, so this is only the visible half.
    .filter((item) => {
      if (role !== 'admin') return true;
      if (!capabilities) return true;
      if (!item.capability) return true;
      return held.has(item.capability);
    })
    .map((item) => ({ id: item.id, label: t(item.labelKey), icon: item.icon }));
}
