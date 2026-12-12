'use client';

/**
 * Admin Financial Management Section — Consolidated Umbrella
 *
 * Replaces the 4 separate financial nav items (paymentGateways,
 * financial, payouts, teachers) with a single "الإيرادات المالية"
 * section containing internal tabs.
 *
 * Each tab renders the EXISTING component (no rewriting):
 *   - Tab 1: اللوحة المالية (AdminFinancialSection)
 *   - Tab 2: المدفوعات (AdminPayoutsSection)
 *   - Tab 3: المعلمين (AdminTeachersSection)
 *   - Tab 4: الرسوم (AdminFeeCatalogSection) — supersedes the old commission-rates tab
 *   - Tab 5: بوابات الدفع (PaymentGatewaysSection) — superadmin only
 */

import { useState, useEffect } from 'react';
import { DollarSign, Wallet, Users, CreditCard, Calendar, Receipt } from 'lucide-react';
import { useAppStore } from '@/stores/app-store';
import { useTranslations } from '@/i18n/use-translations';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import AdminFinanceDashboard from '@/components/admin/admin-finance-dashboard';
import AdminPayoutsSection from '@/components/admin/admin-payouts-section';
import AdminTeachersSection from '@/components/admin/admin-teachers-section';
import PaymentGatewaysSection from '@/components/admin/payment-gateways-section';
import AdminFinancialBreakdownSection from '@/components/admin/admin-financial-breakdown-section';
import AdminFeeCatalogSection from '@/components/admin/admin-fee-catalog-section';
import RefundWindowCard from '@/components/admin/refund-window-card';
import TransferFeeSettingsCard from '@/components/admin/transfer-fee-settings-card';
import type { UserProfile } from '@/lib/types';

type FinancialTab = 'dashboard' | 'breakdown' | 'payouts' | 'teachers' | 'fees' | 'gateways';

interface Props {
  profile: UserProfile;
}

export default function AdminFinancialManagementSection({ profile }: Props) {
  const { t, direction } = useTranslations();
  const [activeTab, setActiveTab] = useState<FinancialTab>('dashboard');
  const isSuperadmin = profile.role === 'superadmin';

  // Restore tab from URL hash on mount
  useEffect(() => {
    const hash = window.location.hash.replace('#financial-', '');
    if (['dashboard', 'breakdown', 'payouts', 'teachers', 'fees', 'gateways'].includes(hash)) {
      setActiveTab(hash as FinancialTab);
    }
  }, []);

  const tabs: Array<{ id: FinancialTab; labelKey: string; icon: typeof DollarSign; superadminOnly?: boolean }> = [
    { id: 'dashboard', labelKey: 'financial.tabDashboard', icon: DollarSign },
    { id: 'breakdown', labelKey: 'financial.tabBreakdown', icon: Calendar },
    { id: 'payouts', labelKey: 'financial.tabPayouts', icon: CreditCard },
    { id: 'teachers', labelKey: 'financial.tabTeachers', icon: Users },
    { id: 'fees', labelKey: 'financial.tabFees', icon: Receipt },
    { id: 'gateways', labelKey: 'financial.tabGateways', icon: Wallet, superadminOnly: true },
  ];

  const visibleTabs = tabs.filter(tab => !tab.superadminOnly || isSuperadmin);

  return (
    <div className="space-y-4" dir={direction}>
      {/* Tab bar */}
      <div className="flex items-center gap-1 border-b pb-2 overflow-x-auto">
        {visibleTabs.map(tab => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <Button
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              variant={isActive ? 'default' : 'ghost'}
              size="sm"
              className={`h-9 text-xs whitespace-nowrap ${isActive ? 'bg-sky-600 text-white dark:bg-white/10 dark:border dark:border-border dark:text-foreground' : ''}`}
              onClick={() => {
                setActiveTab(tab.id);
                window.location.hash = `financial-${tab.id}`;
              }}
            >
              <Icon className="h-3.5 w-3.5 me-1.5" />
              {t(tab.labelKey)}
            </Button>
          );
        })}
      </div>

      {/* Active tab content */}
      <div>
        {activeTab === 'dashboard' && <AdminFinanceDashboard profile={profile} />}
        {activeTab === 'breakdown' && <AdminFinancialBreakdownSection />}
        {activeTab === 'payouts' && (
          <div className="space-y-4">
            <RefundWindowCard mode="hold" />
            <TransferFeeSettingsCard />
            <AdminPayoutsSection />
          </div>
        )}
        {activeTab === 'teachers' && <AdminTeachersSection />}
        {activeTab === 'fees' && <AdminFeeCatalogSection />}
        {activeTab === 'gateways' && isSuperadmin && <PaymentGatewaysSection />}
      </div>
    </div>
  );
}
