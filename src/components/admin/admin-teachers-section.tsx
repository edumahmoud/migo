'use client';

/**
 * Admin Teacher Accounts Section
 *
 * Provides a paginated, searchable list of teacher accounts with
 * financial summary + payout methods. Uses server-side pagination
 * to handle LARGE numbers of teachers without loading them all into
 * the browser.
 *
 * Flow:
 *   1. Admin opens the section → fetches page 1 of teachers
 *   2. Admin can search by name/email → server-side ILIKE filter
 *   3. Admin clicks a teacher → fetches detailed info (payout methods + financial summary)
 *   4. Detail view shows: account info, payout methods (masked), financial summary,
 *      recent transactions (last 10)
 *
 * Security:
 *   - All API calls go through requireAdmin (server-side authorization)
 *   - Payout method encrypted details are NEVER returned by the API
 *   - Only masked summaries (last4, card_brand, wallet_number) are shown
 */

import { downloadXlsx } from '@/lib/export/xlsx-download';
import type { SheetSpec } from '@/lib/export/xlsx-spec';
import { TeacherFixedFeeCell } from '@/components/admin/teacher-fixed-fee-cell';
import { TeacherGatewayShareCell } from '@/components/admin/teacher-gateway-share-cell';
import { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Loader2, Users, Search, ChevronLeft, ChevronRight,
  Wallet, DollarSign, Clock, CheckCircle2, X, Eye, EyeOff,
  HandCoins, Banknote, History, Copy, Download, FileSpreadsheet, AlertTriangle,
} from 'lucide-react';

// Arabic labels for payout method detail fields
const FIELD_LABELS: Record<string, string> = {
  wallet_number: 'adminTeachers.field.walletNumber',
  bank_name: 'adminTeachers.field.bankName',
  account_number: 'adminTeachers.field.accountNumber',
  iban: 'adminTeachers.field.iban',
  holder_name: 'adminTeachers.field.holderName',
  last4: 'adminTeachers.field.last4',
  card_brand: 'adminTeachers.field.cardBrand',
  expiry_month: 'adminTeachers.field.expiryMonth',
  expiry_year: 'adminTeachers.field.expiryYear',
  recipient_identifier: 'adminTeachers.field.recipientIdentifier',
};
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { toast } from 'sonner';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import MascotLoader from '@/components/shared/mascot-loader';
import { SortTh } from '@/components/ui/sort-th';
import { sortRows, type SortDir } from '@/lib/ui/sort';

interface TeacherRow {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  account_status: string;
  created_at: string;
  auto_payout_enabled: boolean;
  subject_count: number;
  student_count: number;
  total_revenue: number;        // backward compat (alias of total_earned)
  total_earned: number;         // ALL money (paid + settled)
  total_settled: number;        // actually sent to teacher
  total_pending: number;        // paid but not settled yet (available + held)
  total_available?: number;     // paid rows past the hold window — settleable now
  total_held?: number;          // paid rows still inside the hold window
  payable?: string;             // available minus open refund debits — what a settlement can send
  // v111: per-teacher platform commission percentage (null = use global rate).
  commission_rate: number | null;
  // v207: fixed amount (EGP) deducted per payment on top of the percentage (null = global default).
  commission_fixed_amount?: number | null;
  // v209: share (%) of the gateway fee this teacher bears when the fee is deducted (null = fee default).
  gateway_fee_teacher_share?: number | null;
  // v235: does this teacher bear the gateway fee on refunds of their sales?
}

interface Pagination {
  page: number;
  page_size: number;
  total_count: number;
  total_pages: number;
}

// Format account_status from snake_case to Title Case.
// "pending_verification" → "Pending Verification"
// "active" → "Active"
// "suspended" → "Suspended"
// "pending" → "Pending"
const formatAccountStatus = (status: string | null | undefined): string => {
  if (!status) return '—';
  return status
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
};

export default function AdminTeachersSection() {
  const { confirmDialog, confirm } = useConfirmDialog();
  const { t, direction, locale } = useTranslations();
  const isRTL = direction === 'rtl';
  const [teachers, setTeachers] = useState<TeacherRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [pagination, setPagination] = useState<Pagination | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTeacherId, setSelectedTeacherId] = useState<string | null>(null);
  const [teacherDetail, setTeacherDetail] = useState<any>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  // Settlement + delivery + transactions state
  const [settlingTeacherId, setSettlingTeacherId] = useState<string | null>(null);
  // The settlement's own transfer fee (bank/wallet) — never the payment gateway
  // fee, which was already taken out of the teacher's share at payment time.
  const [settleFee, setSettleFee] = useState('0');
  const [settleVat, setSettleVat] = useState('0');
  // The platform's own rule: fee % of the payout, VAT % of the fee.
  const [feeSettings, setFeeSettings] = useState<{ fee_percent: number; vat_percent: number } | null>(null);
  const [settleBearer, setSettleBearer] = useState<'platform' | 'teacher'>('platform');
  const [settleReference, setSettleReference] = useState('');
  // The refund deduction the settlement will apply, fetched before the admin
  // transfers anything. Keyed on the teacher and the amount it was computed
  // for, so a stale preview can never look current.
  const [refundPreview, setRefundPreview] = useState<{ key: string | null; loading: boolean; refund: number; error: string | null }>({ key: null, loading: false, refund: 0, error: null });
  const settleAvailable = Number(teacherDetail?.financial_summary?.total_available ?? 0);
  const [deliveringTeacherId, setDeliveringTeacherId] = useState<string | null>(null);
  const [transactionsModal, setTransactionsModal] = useState<{ open: boolean; teacherId: string | null; teacherName: string | null }>({ open: false, teacherId: null, teacherName: null });
  const [transactions, setTransactions] = useState<any[]>([]);
  const [transactionsLoading, setTransactionsLoading] = useState(false);

  // v113: the teacher table sorts on the page that is loaded (the list is
  // paginated on the server); the counters and the export keep the server order.
  type TeacherSortKey = 'name' | 'email' | 'status' | 'subjects' | 'students';
  const [sortKey, setSortKey] = useState<TeacherSortKey>('name');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const sortedTeachers = sortRows(teachers, {
    dir: sortDir,
    get: (th) => (sortKey === 'name'
      ? (th.name || '')
      : sortKey === 'email'
        ? (th.email || '')
        : sortKey === 'status'
          ? formatAccountStatus(th.account_status)
          : sortKey === 'subjects'
            ? Number(th.subject_count ?? 0)
            : Number(th.student_count ?? 0)),
  });
  const onSort = (key: TeacherSortKey, next: SortDir) => {
    if (sortKey === key) setSortDir(next);
    else { setSortKey(key); setSortDir(next); }
  };

  const fetchTeachers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('pageSize', String(pageSize));
      if (searchQuery) params.set('search', searchQuery);
      const res = await fetch(`/api/admin/teachers?${params}`, { headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Failed');
      setTeachers(json.data ?? []);
      setPagination(json.pagination ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, searchQuery]);

  useEffect(() => { fetchTeachers(); }, [fetchTeachers]);

  // Debounce search
  useEffect(() => {
    const timer = setTimeout(() => {
      if (searchInput !== searchQuery) {
        setPage(1);
        setSearchQuery(searchInput);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [searchInput, searchQuery]);

  const fetchTeacherDetail = useCallback(async (teacherId: string) => {
    setDetailLoading(true);
    setSelectedTeacherId(teacherId);
    try {
      const res = await fetch(`/api/admin/teachers/${teacherId}`, { headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Failed');
      setTeacherDetail(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  // Ask the payment gateway for the transfer fee each time the card opens.
  // The number comes from the gateway, never from a percentage typed by hand:
  // Kashier quotes it before the transfer, Paymob returns it with the transfer
  // itself. When no gateway is enabled the dialog says so instead of showing a
  // misleading zero, and the settlement can still be recorded by hand.
  const [feeQuote, setFeeQuote] = useState<{
    available: boolean;
    gateway: string | null;
    fee: number;
    vat: number;
    total: number;
    reason?: string;
  } | null>(null);

  useEffect(() => {
    if (!selectedTeacherId || settleAvailable <= 0) {
      setRefundPreview({ key: null, loading: false, refund: 0, error: null });
      return;
    }
    const key = `${selectedTeacherId}:${settleAvailable.toFixed(2)}`;
    let cancelled = false;
    setRefundPreview((prev) => ({ ...prev, loading: true, error: null }));
    (async () => {
      try {
        const res = await fetch(`/api/admin/teachers/${selectedTeacherId}/payout-preview?amount=${settleAvailable.toFixed(2)}`, { headers: await getCachedAuthHeaders() });
        const json = await res.json();
        if (cancelled) return;
        if (!json?.success || !json.manual_preview) throw new Error('preview_failed');
        setRefundPreview({ key, loading: false, refund: Number(json.manual_preview.refund_deduction ?? 0), error: null });
      } catch {
        if (!cancelled) setRefundPreview({ key, loading: false, refund: 0, error: 'preview_failed' });
      }
    })();
    return () => { cancelled = true; };
  }, [selectedTeacherId, settleAvailable]);

  useEffect(() => {
    if (!selectedTeacherId) return;
    let cancelled = false;
    const available = settleAvailable;
    (async () => {
      try {
        const res = await fetch(`/api/finance/transfer-fee?amount=${available.toFixed(2)}`, {
          headers: await getCachedAuthHeaders(),
        });
        const json = await res.json();
        if (cancelled || !json?.success) return;
        setFeeQuote({
          available: Boolean(json.available),
          gateway: json.gateway ?? null,
          fee: Number(json.fee ?? 0),
          vat: Number(json.vat ?? 0),
          total: Number(json.total ?? 0),
          reason: json.reason,
        });
        setSettleFee(Number(json.fee ?? 0).toFixed(2));
        setSettleVat(Number(json.vat ?? 0).toFixed(2));
      } catch {
        if (!cancelled) setFeeQuote({ available: false, gateway: null, fee: 0, vat: 0, total: 0, reason: 'gateway_error' });
      }
    })();
    return () => { cancelled = true; };
  }, [selectedTeacherId, settleAvailable]);

  // ── Settlement handler (manual — admin records money sent outside system) ──
  const handleSettle = async (
    teacherId: string,
    amount: number,
    extra?: { transferFee?: number; transferVat?: number; feeManual?: boolean; feeBearer?: 'platform' | 'teacher'; refundDeduction?: number; transferReference?: string },
  ) => {
    if (settlingTeacherId) return;
    // Auto-payout teachers send immediately (safety is on the verified payout method).
    let isAuto = false;
    try {
      const pv = await fetch(`/api/admin/teachers/${teacherId}/payout-preview`, { headers: await getCachedAuthHeaders() });
      const pj = await pv.json();
      isAuto = !!(pj?.success && pj.auto_payout);
    } catch { /* fall back to the manual flow */ }
    if (!isAuto) {
      const fee = extra?.transferFee ?? 0;
      const vat = extra?.transferVat ?? 0;
      const refund = extra?.refundDeduction ?? 0;
      const net = Math.round((amount - refund - (extra?.feeBearer === 'teacher' ? fee + vat : 0)) * 100) / 100;
      const okSettle = await confirm({
        title: t('adminTeachers.confirmSettleTitle'),
        description: refund > 0
          ? t('adminTeachers.confirmSettleDescRefund', { amount: amount.toFixed(2), refund: refund.toFixed(2), net: net.toFixed(2) })
          : fee > 0
          ? t('adminTeachers.confirmSettleDescFee', { amount: amount.toFixed(2), fee: fee.toFixed(2), vat: vat.toFixed(2), net: net.toFixed(2) })
          : t('adminTeachers.confirmSettleDesc', { amount: amount.toFixed(2) }),
        confirmLabel: t('adminTeachers.settleLabel'),
        cancelLabel: t('adminTeachers.cancelLabel'),
      });
      if (!okSettle) return;
    }
    setSettlingTeacherId(teacherId);
    try {
      const res = await fetch(`/api/admin/teachers/${teacherId}/settle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({
          amount,
          ...(extra?.transferFee !== undefined ? { transfer_fee: extra.transferFee } : {}),
          ...(extra?.transferVat !== undefined ? { transfer_vat: extra.transferVat } : {}),
          ...(extra?.feeManual ? { fee_manual: true } : {}),
          ...(extra?.feeBearer ? { fee_bearer: extra.feeBearer } : {}),
          ...(extra?.transferReference ? { transfer_reference: extra.transferReference } : {}),
        }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(json.message || t('adminTeachers.settleSuccess'));
        await fetchTeachers(); // refresh list
        if (selectedTeacherId === teacherId) await fetchTeacherDetail(teacherId);
        setSettleFee('0');
        setSettleVat('0');
        setSettleReference('');
      } else {
        toast.error(json.error || t('adminTeachers.settleFailed'));
      }
    } catch {
      toast.error(t('adminTeachers.unexpectedError'));
    } finally {
      setSettlingTeacherId(null);
    }
  };

  // ── Verify a teacher's payout method once (admin sees the account holder name) ──
  const handleVerifyMethod = async (methodId: string) => {
    if (!selectedTeacherId) return;
    try {
      const dres = await fetch(`/api/admin/teachers/${selectedTeacherId}/payout-details`, { headers: await getCachedAuthHeaders() });
      const dj = await dres.json();
      const m = (dj?.payout_methods ?? []).find((x: { id: string }) => x.id === methodId);
      const name = String(m?.details?.holder_name ?? '').trim();
      if (!name) { toast.error(t('adminTeachers.unexpectedError')); return; }
      const ok = await confirm({
        title: t('adminTeachers.verifyMethodTitle'),
        description: t('adminTeachers.verifyMethodDesc', { name }),
        confirmLabel: t('adminTeachers.verifyMethodBtn'),
        cancelLabel: t('adminTeachers.cancelLabel'),
      });
      if (!ok) return;
      const res = await fetch(`/api/teacher/payout-methods/${methodId}/verify`, { method: 'POST', headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (json.success) {
        toast.success(t('adminTeachers.verifyMethodDone'));
        await fetchTeacherDetail(selectedTeacherId);
      } else {
        toast.error(json.error || t('adminTeachers.unexpectedError'));
      }
    } catch {
      toast.error(t('adminTeachers.unexpectedError'));
    }
  };

  // ── Deliver payment handler (through the payout system) ──
  const handleDeliverPayment = async (teacherId: string, amount: number, payoutMethodId: string) => {
    if (deliveringTeacherId) return;
    const okDeliver = await confirm({ title: t('adminTeachers.confirmDeliverTitle'), description: t('adminTeachers.confirmDeliverDesc', { amount: amount.toFixed(2) }), confirmLabel: t('adminTeachers.deliverLabel'), cancelLabel: t('adminTeachers.cancelLabel') });
    if (!okDeliver) return;
    setDeliveringTeacherId(teacherId);
    try {
      const res = await fetch(`/api/admin/teachers/${teacherId}/deliver-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ amount, payout_method_id: payoutMethodId }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(json.message || t('adminTeachers.deliverSuccess'));
        await fetchTeachers();
      } else {
        toast.error(json.error || t('adminTeachers.deliverFailed'));
      }
    } catch {
      toast.error(t('adminTeachers.unexpectedError'));
    } finally {
      setDeliveringTeacherId(null);
    }
  };

  // ── Fetch transactions log for a teacher ──
  const fetchTransactions = async (teacherId: string, teacherName: string | null) => {
    setTransactionsModal({ open: true, teacherId, teacherName });
    setTransactionsLoading(true);
    setTransactions([]);
    try {
      const res = await fetch(`/api/admin/teachers/${teacherId}/transactions`, {
        headers: await getCachedAuthHeaders(),
      });
      const json = await res.json();
      if (json.success) {
        setTransactions(json.transactions ?? []);
      } else {
        toast.error(json.error || t('adminTeachers.fetchTxFailed'));
      }
    } catch {
      toast.error(t('adminTeachers.unexpectedError'));
    } finally {
      setTransactionsLoading(false);
    }
  };

  // ── Per-teacher Excel export (N2) ──
  // Generates an Excel workbook with two sheets:
  //   Sheet 1: Teacher summary (name, email, subject_count, student_count, totals)
  //   Sheet 2: All financial_ledger entries for this teacher (filtered by status=paid|settled)
  const [exportingTeacherId, setExportingTeacherId] = useState<string | null>(null);
  const [exportingAll, setExportingAll] = useState(false);
  // G3 — bulk settle: per-row checkbox + bulk settle action
  const [selectedTeacherIds, setSelectedTeacherIds] = useState<Set<string>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  const [bulkSettling, setBulkSettling] = useState(false);

  // Auto-payout feature flags (read once on mount; reflects env vars)
  // We can't read env vars directly from the client, so we infer them
  // from the per-teacher toggle endpoint's response field
  // `feature_globally_enabled` + `paymob_configured`. Until then, we
  // assume the platform-wide toggle is on (admin can verify in Vercel).
  const [bulkToggling, setBulkToggling] = useState(false);
  const [togglingTeacherId, setTogglingTeacherId] = useState<string | null>(null);
  const [autoPayoutWarnings, setAutoPayoutWarnings] = useState<Record<string, string>>({});

  // v111: per-teacher commission editing state.
  //   editingCommission[teacherId] = the draft text in the input (string
  //     so the user can clear + type freely; parsed on save).
  //   savingCommission[teacherId] = true while the PATCH is in-flight.
  //   The list view shows an inline editable <Input> + Save/Cancel buttons.
  //   Detail modal shows the resolved rate (per-teacher override OR
  //   global fallback).
  const [editingCommission, setEditingCommission] = useState<Record<string, string>>({});
  const [savingCommission, setSavingCommission] = useState<Record<string, boolean>>({});

  // Begin inline edit for a teacher's commission.
  const startEditCommission = (teacherId: string, currentValue: number | null) => {
    // Pre-fill: empty string when null (admin can type a number or leave
    // empty to clear the override). Show the existing number otherwise.
    setEditingCommission((prev) => ({
      ...prev,
      [teacherId]: currentValue === null ? '' : String(currentValue),
    }));
  };

  const cancelEditCommission = (teacherId: string) => {
    setEditingCommission((prev) => {
      const next = { ...prev };
      delete next[teacherId];
      return next;
    });
  };

  // PATCH /api/admin/teachers/[id]/commission
  // Body: { commission_rate: number | null }
  //   - number (0-100): explicit per-teacher override
  //   - null: clears the override (uses global rate)
  // HISTORICAL SAFETY: this only updates users.commission_rate.
  // Existing financial_ledger rows keep their snapshot commission_rate.
  const saveCommission = async (teacherId: string) => {
    const draft = (editingCommission[teacherId] ?? '').trim();
    let newValue: number | null;
    if (draft === '') {
      // Empty = clear override → fall back to global rate
      newValue = null;
    } else {
      const parsed = Number(draft);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
        toast.error(t('adminTeachers.commissionInvalid'));
        return;
      }
      // Round to 2 decimals (matches NUMERIC(5,2) precision)
      newValue = Math.round(parsed * 100) / 100;
    }

    setSavingCommission((prev) => ({ ...prev, [teacherId]: true }));
    try {
      const res = await fetch(`/api/admin/teachers/${teacherId}/commission`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ commission_rate: newValue }),
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error || t('adminTeachers.commissionUpdateFailed'));
        return;
      }
      // Optimistically update the local teachers list
      setTeachers((prev) => prev.map((t) =>
        t.id === teacherId
          ? { ...t, commission_rate: json.commission_rate }
          : t
      ));
      // Exit edit mode
      setEditingCommission((prev) => {
        const next = { ...prev };
        delete next[teacherId];
        return next;
      });
      // Inform the admin of the historical-safety guarantee.
      toast.success(
        json.source === 'unchanged'
          ? t('adminTeachers.commissionUnchanged')
          : t('adminTeachers.commissionUpdated'),
      );
    } catch (err) {
      console.error('[commission-patch] failed', err);
      toast.error(t('adminTeachers.unexpectedError'));
    } finally {
      setSavingCommission((prev) => {
        const next = { ...prev };
        delete next[teacherId];
        return next;
      });
    }
  };

  const toggleAutoPayout = async (teacherId: string, currentEnabled: boolean) => {
    if (togglingTeacherId) return;
    setTogglingTeacherId(teacherId);
    const newEnabled = !currentEnabled;
    try {
      const res = await fetch(`/api/admin/teachers/${teacherId}/auto-payout`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ enabled: newEnabled }),
      });
      const json = await res.json();
      if (json.success) {
        // Optimistically update the local state
        setTeachers((prev) => prev.map((t) =>
          t.id === teacherId ? { ...t, auto_payout_enabled: newEnabled } : t
        ));
        if (json.warning) {
          setAutoPayoutWarnings((prev) => ({ ...prev, [teacherId]: json.warning }));
          toast.warning(json.warning);
        } else {
          setAutoPayoutWarnings((prev) => {
            const next = { ...prev };
            delete next[teacherId];
            return next;
          });
          toast.success(newEnabled
            ? t('adminTeachers.autopayEnabled')
            : t('adminTeachers.autopayDisabled'));
        }
      } else {
        toast.error(json.error || t('adminTeachers.toggleFailed'));
      }
    } catch (err) {
      console.error('[auto-payout-toggle] failed', err);
      toast.error(t('adminTeachers.unexpectedError'));
    } finally {
      setTogglingTeacherId(null);
    }
  };

  const handleBulkToggleAutoPayout = async (enabled: boolean) => {
    if (bulkToggling) return;
    const eligible = teachers.filter((t) => Number(t.total_pending ?? 0) > 0);
    if (eligible.length === 0) {
      toast.error(t('adminTeachers.noEligibleTeachers'));
      return;
    }
    const confirmed = await confirm({
      title: t('adminTeachers.confirmTitle'),
      description: enabled ? t('adminTeachers.bulkEnableDesc', { count: eligible.length }) : t('adminTeachers.bulkDisableDesc', { count: eligible.length }),
      confirmLabel: t('adminTeachers.confirmLabel'),
      cancelLabel: t('adminTeachers.cancelLabel'),
    });
    if (!confirmed) return;
    setBulkToggling(true);
    try {
      const res = await fetch(`/api/admin/teachers/bulk-toggle-auto-payout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ enabled }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(enabled ? t('adminTeachers.bulkEnableSuccess', { count: json.updated_count }) : t('adminTeachers.bulkDisableSuccess', { count: json.updated_count }));
        await fetchTeachers(); // refresh
      } else {
        toast.error(json.error || t('adminTeachers.bulkToggleFailed'));
      }
    } catch (err) {
      console.error('[bulk-toggle-auto-payout] failed', err);
      toast.error(t('adminTeachers.unexpectedError'));
    } finally {
      setBulkToggling(false);
    }
  };

  const toggleTeacherSelection = (teacherId: string) => {
    setSelectedTeacherIds((prev) => {
      const next = new Set(prev);
      if (next.has(teacherId)) {
        next.delete(teacherId);
      } else {
        next.add(teacherId);
      }
      return next;
    });
  };

  const toggleSelectAllOnPage = () => {
    setSelectedTeacherIds((prev) => {
      // If all currently-visible teachers are already selected, clear.
      // Otherwise, select all currently-visible teachers.
      const allVisibleIds = teachers.map((t) => t.id);
      const allSelected = allVisibleIds.every((id) => prev.has(id));
      if (allSelected) {
        const next = new Set(prev);
        for (const id of allVisibleIds) next.delete(id);
        return next;
      } else {
        const next = new Set(prev);
        for (const id of allVisibleIds) next.add(id);
        return next;
      }
    });
  };

  const handleBulkSettle = async () => {
    if (bulkSettling) return;
    if (selectedTeacherIds.size === 0) {
      toast.error(t('adminTeachers.noneSelected'));
      return;
    }

    // Build the settlements payload — one entry per selected teacher,
    // settling their full available pending balance.
    const settlements = teachers
      .filter((t) => selectedTeacherIds.has(t.id) && Number(t.total_pending ?? 0) > 0)
      .map((t) => ({
        teacher_id: t.id,
        amount: Number(t.total_pending ?? 0),
      }));

    if (settlements.length === 0) {
      toast.error(t('adminTeachers.noAmounts'));
      return;
    }

    const confirmed = await confirm({
      title: t('adminTeachers.bulkSettleTitle'),
      description: t('adminTeachers.bulkSettleDesc', { count: settlements.length, total: settlements.reduce((s, x) => s + x.amount, 0).toFixed(2) }),
      confirmLabel: t('adminTeachers.settleLabel'),
      cancelLabel: t('adminTeachers.cancelLabel'),
    });
    if (!confirmed) return;

    setBulkSettling(true);
    try {
      const res = await fetch(`/api/admin/teachers/bulk-settle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ settlements }),
      });
      const json = await res.json();
      if (json.success) {
        const { succeeded, failed, total_settled } = json.summary;
        toast.success(
          t('adminTeachers.bulkSettleResult', { succeeded: succeeded, total: succeeded + failed, amount: Number(total_settled).toFixed(2) })
        );
        setSelectedTeacherIds(new Set()); // clear selection
        await fetchTeachers(); // refresh list
      } else {
        toast.error(json.error || t('adminTeachers.bulkSettleFailed'));
      }
    } catch (err) {
      console.error('[bulk-settle] failed', err);
      toast.error(t('adminTeachers.bulkSettleUnexpected'));
    } finally {
      setBulkSettling(false);
    }
  };

  const handleExportTeacher = async (teacher: TeacherRow) => {
    setExportingTeacherId(teacher.id);
    try {
      // Fetch all financial_ledger rows for this teacher (paid + settled only)
      const params = new URLSearchParams({
        teacher_id: teacher.id,
        page_size: '100',
      });
      const res = await fetch(`/api/admin/financial-ledger?${params}`, {
        headers: await getCachedAuthHeaders(),
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error || t('adminTeachers.fetchTeacherFailed'));
        return;
      }

      // Sheet 1: Teacher summary
      const summaryData: Array<Array<string | number>> = [
        [t('adminTeachers.exField'), t('adminTeachers.exValue')],
        [t('adminTeachers.exName'), teacher.name],
        [t('adminTeachers.exEmail'), teacher.email],
        [t('adminTeachers.exPhone'), teacher.phone ?? '—'],
        [t('adminTeachers.exStatus'), formatAccountStatus(teacher.account_status)],
        [t('adminTeachers.exRegDate'), new Date(teacher.created_at).toLocaleDateString('ar-EG-u-nu-latn')],
        [t('adminTeachers.exSubjectCount'), teacher.subject_count],
        [t('adminTeachers.exStudentCount'), teacher.student_count],
        // v111: per-teacher commission (null = uses global rate)
        [t('adminTeachers.exCommission'), teacher.commission_rate === null || teacher.commission_rate === undefined
          ? t('adminTeachers.exCommissionGlobal')
          : `${Number(teacher.commission_rate).toFixed(2)}%`],
        [t('adminTeachers.exTotalRevenue'), Number(teacher.total_earned ?? 0).toFixed(2)],
        [t('adminTeachers.exSettled'), Number(teacher.total_settled ?? 0).toFixed(2)],
        [t('adminTeachers.exAvailable'), Number(teacher.total_pending ?? 0).toFixed(2)],
        [t('adminTeachers.exTxCount'), json.summary?.transaction_count ?? json.data?.length ?? 0],
      ];
      const summaryRows = summaryData.slice(1);

      // Sheet 2: Transactions (financial_ledger rows)
      const ledgerRows = (json.data ?? []) as Array<Record<string, unknown>>;
      const txHeaders = [t('adminTeachers.exDate'), t('adminTeachers.exStudent'), t('adminTeachers.exSubject'), t('adminTeachers.exTotal'), t('adminTeachers.exPlatformShare'), t('adminTeachers.exTeacherShare'), t('adminTeachers.exCurrency'), t('adminTeachers.exStatus'), t('adminTeachers.colCommission')];
      const txRows: Array<Array<string | number>> = ledgerRows.map((r) => [
        new Date(String(r.created_at)).toLocaleDateString('ar-EG-u-nu-latn'),
        String(r.student_name ?? '—'),
        String(r.subject_name ?? '—'),
        Number(r.gross_amount ?? 0).toFixed(2),
        Number(r.platform_share ?? 0).toFixed(2),
        Number(r.teacher_share ?? 0).toFixed(2),
        String(r.currency ?? 'EGP'),
        t('financial.status.' + String(r.status ?? '')) || formatAccountStatus(String(r.status ?? '')) || '—',
        Number(r.commission_rate ?? 0).toFixed(2),
      ]);

      const sheets: SheetSpec[] = [
        {
          name: t('adminTeachers.sheetSummary'),
          headers: [t('adminTeachers.exField'), t('adminTeachers.exValue')],
          rows: summaryRows as string[][],
          widths: [30, 35],
        },
        {
          name: t('adminTeachers.sheetTransactions'),
          headers: ledgerRows.length > 0 ? txHeaders : [t('adminTeachers.exNoTx')],
          rows: ledgerRows.length > 0 ? txRows : ([] as string[][]),
          moneyCols: [4, 5, 6],
        },
      ];

      const safeName = (teacher.name || 'teacher').replace(/[\\/:*?"<>|]/g, '_').slice(0, 50);
      const fileName = `teacher_${safeName}_${new Date().toISOString().slice(0, 10)}.xlsx`;
      await downloadXlsx({
        fileName,
        title: t('adminTeachers.exCoverTitle'),
        subject: teacher.name,
        lang: locale === 'ar' ? 'ar' : 'en',
        sheets,
      });
      toast.success(t('adminTeachers.exportTxSuccess', { count: ledgerRows.length, fileName }));
    } catch (err) {
      console.error('[export-teacher] failed', err);
      toast.error(t('adminTeachers.exportTeacherFailed'));
    } finally {
      setExportingTeacherId(null);
    }
  };

  // ── Export ALL teachers (current page) as a single Excel workbook ──
  // Sheet 1: Teachers list with all financial summary columns
  // Sheet 2: Totals row (sum of all teachers on this page)
  const handleExportAllTeachers = async () => {
    if (teachers.length === 0) {
      toast.error(t('adminTeachers.noTeachersExport'));
      return;
    }
    setExportingAll(true);
    try {


      // Sheet 1: Teachers list
      const headers = [
        t('adminTeachers.exName'), t('adminTeachers.exEmailShort'), t('adminTeachers.exPhone'), t('adminTeachers.exStatus'),
        t('adminTeachers.exSubjects'), t('adminTeachers.exStudents'),
        t('adminTeachers.colCommission'), // v111
        t('adminTeachers.exTotalEarned'), t('adminTeachers.exSettledShort'), t('adminTeachers.exAvailableShort'), t('adminTeachers.exRegDate'),
      ];
      const rows = teachers.map((th) => [
        th.name, th.email, th.phone ?? '—', formatAccountStatus(th.account_status),
        th.subject_count, th.student_count,
        // v111: per-teacher commission (null = uses global rate)
        th.commission_rate === null || th.commission_rate === undefined
          ? t('adminTeachers.generalShort')
          : `${Number(th.commission_rate).toFixed(2)}%`,
        Number(th.total_earned ?? 0).toFixed(2),
        Number(th.total_settled ?? 0).toFixed(2),
        Number(th.total_pending ?? 0).toFixed(2),
        new Date(th.created_at).toLocaleDateString('ar-EG-u-nu-latn'),
      ]);
      // Totals row
      const totalsRow = [
        t('adminTeachers.exTotalRow'), '', '', '',
        teachers.reduce((s, t) => s + t.subject_count, 0),
        teachers.reduce((s, t) => s + t.student_count, 0),
        '', // commission % has no total (per-teacher value)
        teachers.reduce((s, t) => s + Number(t.total_earned ?? 0), 0).toFixed(2),
        teachers.reduce((s, t) => s + Number(t.total_settled ?? 0), 0).toFixed(2),
        teachers.reduce((s, t) => s + Number(t.total_pending ?? 0), 0).toFixed(2),
        '',
      ];
      const fileName = `teachers_page${page}_${new Date().toISOString().slice(0, 10)}.xlsx`;
      await downloadXlsx({
        fileName,
        title: t('adminTeachers.exCoverAllTitle'),
        subject: `${t('adminTeachers.exTotalRow')}: ${teachers.length}`,
        lang: locale === 'ar' ? 'ar' : 'en',
        sheets: [{
          name: t('adminTeachers.sheetTeachers', { page }),
          headers,
          rows: [...rows, totalsRow],
          moneyCols: [8, 9, 10],
          widths: [25, 30, 15, 12, 10, 10, 12, 14, 14, 14, 14],
        }],
      });
      toast.success(t('adminTeachers.exportTeachersSuccess', { count: teachers.length, fileName }));
    } catch (err) {
      console.error('[export-all-teachers] failed', err);
      toast.error(t('adminTeachers.exportTeachersFailed'));
    } finally {
      setExportingAll(false);
    }
  };

  return (
    <div className="space-y-6" dir={direction}>
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Users className="h-6 w-6 text-sky-600 dark:text-foreground" />
          {t('admin.teacherAccounts') || 'حسابات المعلمين'}
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          {t('admin.teacherAccountsDesc') || 'إدارة حسابات المعلمين وعرض المعلومات المالية'}
        </p>
      </div>

      {/* Search bar + Export all + Bulk settle (G3) */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute h-4 w-4 text-muted-foreground ms-2 mt-2.5" />
          <Input
            type="text"
            placeholder={t('admin.searchTeachers') || 'بحث بالاسم أو البريد الإلكتروني...'}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="ps-8 h-9"
          />
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-9 gap-1 border-emerald-300 text-emerald-700 dark:text-foreground hover:bg-emerald-50 dark:hover:bg-emerald-900/30 dark:border-emerald-500/30"
          onClick={handleExportAllTeachers}
          disabled={exportingAll || teachers.length === 0}
          title={t('adminTeachers.exportAllTitle')}
        >
          {exportingAll ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <FileSpreadsheet className="h-4 w-4" />
          )}
          {t('adminTeachers.exportAll')}
        </Button>
        <Button
          size="sm"
          variant={selectMode ? 'secondary' : 'outline'}
          className="h-9 gap-1"
          onClick={() => { setSelectMode((v) => !v); setSelectedTeacherIds(new Set()); }}
        >
          {selectMode ? 'إلغاء التحديد' : 'تحديد'}
        </Button>
        {/* G3 — bulk settle (selection mode only) */}
        {selectMode && <Button
          size="sm"
          variant="default"
          className="h-9 gap-1 bg-emerald-600 hover:bg-emerald-700 text-white dark:bg-emerald-600 dark:text-white"
          onClick={handleBulkSettle}
          disabled={bulkSettling || selectedTeacherIds.size === 0}
          title={t('adminTeachers.settleSelectedTitle')}
        >
          {bulkSettling ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <HandCoins className="h-4 w-4" />
          )}
          {t('adminTeachers.settleSelected', { count: selectedTeacherIds.size })}
        </Button>}
        {/* Auto-payout bulk toggles */}
        <Button
          size="sm"
          variant="outline"
          className="h-9 gap-1 border-sky-300 text-sky-700 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/30 dark:border-border"
          onClick={() => handleBulkToggleAutoPayout(true)}
          disabled={bulkToggling}
          title={t('adminTeachers.enableAllTitle')}
        >
          {bulkToggling ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {t('adminTeachers.enableAll')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-9 gap-1 border-rose-300 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-900/30 dark:border-rose-500/30"
          onClick={() => handleBulkToggleAutoPayout(false)}
          disabled={bulkToggling}
          title={t('adminTeachers.disableAllTitle')}
        >
          {t('adminTeachers.disableAll')}
        </Button>
      </div>

      {/* Teachers list */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t('admin.teachersList') || 'قائمة المعلمين'}</CardTitle>
          {pagination && (
            <CardDescription className="text-xs">
              {pagination.total_count} {t('admin.teachersTotal') || 'معلم'} • {t('common.page')} {page} {t('common.of')} {pagination.total_pages || 1}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex items-center justify-center py-20">
              <MascotLoader kind="ai" size={96} />
            </div>
          ) : error ? (
            <div className="flex flex-col items-center py-20 gap-4">
              <p className="text-sm text-rose-600 dark:text-rose-300">{error}</p>
              <Button onClick={fetchTeachers} variant="outline" size="sm">{t('adminTeachers.retry')}</Button>
            </div>
          ) : teachers.length === 0 ? (
            <div className="flex flex-col items-center py-16 gap-3">
              <Users className="h-8 w-8 text-muted-foreground opacity-30" />
              <p className="text-sm text-muted-foreground">{t('admin.noTeachers') || 'لا يوجد معلمون'}</p>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b bg-muted/30">
                    <tr className="text-end">
                      {selectMode && <th className="p-3 text-center font-medium w-10">
                        {/* G3 — select-all checkbox */}
                        <input
                          type="checkbox"
                          aria-label={t('adminTeachers.selectAllAria')}
                          checked={
                            teachers.length > 0 &&
                            teachers.every((t) => selectedTeacherIds.has(t.id))
                          }
                          onChange={toggleSelectAllOnPage}
                          onClick={(e) => e.stopPropagation()}
                          className="h-4 w-4 cursor-pointer accent-emerald-600"
                        />
                      </th>}
                      <SortTh label={t('common.name')} active={sortKey === 'name'} dir={sortDir} onSort={(d) => onSort('name', d)} className="p-3 text-start font-medium" />
                      <SortTh label={t('common.email')} active={sortKey === 'email'} dir={sortDir} onSort={(d) => onSort('email', d)} className="p-3 text-start font-medium" />
                      <SortTh label={t('common.status')} active={sortKey === 'status'} dir={sortDir} onSort={(d) => onSort('status', d)} className="p-3 text-start font-medium" />
                      <SortTh label={t('subjects.subjects') || 'المقررات'} active={sortKey === 'subjects'} dir={sortDir} onSort={(d) => onSort('subjects', d)} align="center" className="p-3 text-center font-medium" />
                      <SortTh label={t('admin.students') || 'الطلاب'} active={sortKey === 'students'} dir={sortDir} onSort={(d) => onSort('students', d)} align="center" className="p-3 text-center font-medium" />
                      <th className="p-3 text-center font-medium text-violet-600 dark:text-foreground">{t('adminTeachers.colCommission')}</th>
                      <th className="p-3 text-center font-medium text-violet-600 dark:text-foreground">{t('adminTeachers.colFixedFee')}</th>
                      <th className="p-3 text-center font-medium text-violet-600 dark:text-foreground">{t('adminTeachers.colGwShare')}</th>
                      <th className="p-3 text-center font-medium text-sky-600 dark:text-foreground">{t('adminTeachers.colAutopay')}</th>
                      <th className="p-3 text-center font-medium"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedTeachers.map((teacher) => (
                      <tr
                        key={teacher.id}
                        className={`border-b hover:bg-muted/20 cursor-pointer transition-colors ${selectedTeacherIds.has(teacher.id) ? 'bg-emerald-50/50 dark:bg-emerald-500/15' : ''}`}
                        onClick={() => fetchTeacherDetail(teacher.id)}
                      >
                        {selectMode && <td className="p-3 text-center" onClick={(e) => e.stopPropagation()}>
                          {/* G3 — per-row checkbox */}
                          <input
                            type="checkbox"
                            aria-label={t('adminTeachers.selectTeacherAria', { name: teacher.name })}
                            checked={selectedTeacherIds.has(teacher.id)}
                            onChange={() => toggleTeacherSelection(teacher.id)}
                            className="h-4 w-4 cursor-pointer accent-emerald-600"
                          />
                        </td>}
                        <td className="p-3 text-start font-medium truncate max-w-[150px]">{teacher.name}</td>
                        <td className="p-3 text-start text-xs text-muted-foreground truncate max-w-[180px]">{teacher.email}</td>
                        <td className="p-3 text-center">
                          <Badge variant="secondary" className={
                            teacher.account_status === 'active' ? 'bg-emerald-100 text-emerald-700' :
                            teacher.account_status === 'suspended' ? 'bg-rose-100 text-rose-700' :
                            'bg-amber-100 text-amber-700'
                          }>
                            {formatAccountStatus(teacher.account_status)}
                          </Badge>
                        </td>
                        <td className="p-3 text-center text-xs">{teacher.subject_count}</td>
                        <td className="p-3 text-center text-xs">{teacher.student_count}</td>
                        <td className="p-3 text-center" onClick={(e) => e.stopPropagation()}>
                          {/* v111: per-teacher platform commission %
                              — editable inline. Null = use global rate. */}
                          {editingCommission[teacher.id] !== undefined ? (
                            <div className="flex flex-col items-center gap-1 min-w-[110px]">
                              <Input
                                type="number"
                                inputMode="decimal"
                                step="0.01"
                                min="0"
                                max="100"
                                aria-label={t('adminTeachers.commissionAria', { name: teacher.name })}
                                value={editingCommission[teacher.id]}
                                onChange={(e) =>
                                  setEditingCommission((prev) => ({
                                    ...prev,
                                    [teacher.id]: e.target.value,
                                  }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    saveCommission(teacher.id);
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    cancelEditCommission(teacher.id);
                                  }
                                }}
                                placeholder={t('adminTeachers.generalShort')}
                                disabled={savingCommission[teacher.id]}
                                className="h-7 w-20 text-center text-xs"
                              />
                              <div className="flex items-center gap-1">
                                <Button
                                  size="sm"
                                  variant="default"
                                  className="h-6 px-2 text-[10px]"
                                  onClick={() => saveCommission(teacher.id)}
                                  disabled={savingCommission[teacher.id]}
                                  title={t('adminTeachers.saveLabel')}
                                >
                                  {savingCommission[teacher.id]
                                    ? <Loader2 className="h-3 w-3 animate-spin" />
                                    : t('adminTeachers.saveLabel')}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-6 px-2 text-[10px]"
                                  onClick={() => cancelEditCommission(teacher.id)}
                                  disabled={savingCommission[teacher.id]}
                                  title={t('adminTeachers.cancelTitle')}
                                >
                                  {t('adminTeachers.cancelLabel')}
                                </Button>
                              </div>
                              <p className="text-[9px] text-muted-foreground text-center max-w-[150px]">
                                {t('adminTeachers.emptyForGlobal')}
                              </p>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => startEditCommission(teacher.id, teacher.commission_rate)}
                              className="inline-flex items-center gap-1 rounded-md border border-transparent hover:border-violet-300 hover:bg-violet-50 dark:hover:bg-violet-900/10 px-2 py-1 text-xs font-mono font-medium text-violet-700 dark:text-foreground transition-colors dark:hover:border-violet-500/30"
                              title={t('adminTeachers.clickToEditCommission')}
                            >
                              {teacher.commission_rate === null || teacher.commission_rate === undefined ? (
                                // No rate of their own: say so plainly, so a missing rate is
                                // visible while scanning the table rather than found later in
                                // the ledger as a zero. The rate itself still comes from the
                                // global setting exactly as before.
                                <span
                                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:border-amber-500/40 dark:bg-amber-900/20 dark:text-amber-200"
                                  title={t('adminTeachers.commissionUnsetTitle')}
                                >
                                  <AlertTriangle className="h-3 w-3" />
                                  {t('adminTeachers.commissionUnset')}
                                </span>
                              ) : (
                                `${Number(teacher.commission_rate).toFixed(2)}%`
                              )}
                            </button>
                          )}
                        </td>
                        <td className="p-3 text-center" onClick={(e) => e.stopPropagation()}>
                          <TeacherFixedFeeCell
                            teacherId={teacher.id}
                            teacherName={teacher.name}
                            value={teacher.commission_fixed_amount}
                            onSaved={(v) => setTeachers((prev) => prev.map((x) => x.id === teacher.id ? { ...x, commission_fixed_amount: v } : x))}
                          />
                        </td>
                        <td className="p-3 text-center" onClick={(e) => e.stopPropagation()}>
                          <TeacherGatewayShareCell
                            teacherId={teacher.id}
                            teacherName={teacher.name}
                            value={teacher.gateway_fee_teacher_share}
                            onSaved={(v) => setTeachers((prev) => prev.map((x) => x.id === teacher.id ? { ...x, gateway_fee_teacher_share: v } : x))}
                          />
                        </td>
                        <td className="p-3 text-center" onClick={(e) => e.stopPropagation()}>
                          {/* Auto-payout per-teacher toggle */}
                          <button
                            type="button"
                            role="switch"
                            aria-checked={teacher.auto_payout_enabled}
                            aria-label={t('adminTeachers.autopayAria', { name: teacher.name })}
                            disabled={togglingTeacherId === teacher.id}
                            onClick={() => toggleAutoPayout(teacher.id, teacher.auto_payout_enabled)}
                            title={
                              teacher.auto_payout_enabled
                                ? t('adminTeachers.autopayEnabledTitle')
                                : t('adminTeachers.autopayDisabledTitle')
                            }
                            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-sky-500 focus:ring-offset-2 disabled:opacity-50 ${
                              teacher.auto_payout_enabled
                                ? 'bg-sky-600 dark:bg-white/10 dark:border dark:border-border'
                                : 'bg-muted-foreground/30'
                            }`}
                          >
                            {togglingTeacherId === teacher.id ? (
                              <Loader2 className="h-3 w-3 animate-spin text-white absolute start-1.5" />
                            ) : (
                              <span
                                className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow ring-0 transition-[margin] duration-200 ease-in-out ${
                                  teacher.auto_payout_enabled ? 'ms-4' : 'ms-0.5'
                                }`}
                              />
                            )}
                          </button>
                          {autoPayoutWarnings[teacher.id] && (
                            <div className="text-[10px] text-amber-600 mt-1 max-w-[120px] dark:text-foreground">
                              {t('adminTeachers.needsSetup')}
                            </div>
                          )}
                        </td>
                        <td className="p-3 text-center">
                          <div className="flex items-center gap-1 justify-center">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 text-xs"
                              onClick={() => fetchTeacherDetail(teacher.id)}
                            >
                              {t('common.view') || 'عرض'}
                            </Button>
                            {/* سجل المعاملات */}
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 text-xs gap-1 text-sky-600 dark:text-foreground"
                              onClick={(e) => {
                                e.stopPropagation();
                                fetchTransactions(teacher.id, teacher.name);
                              }}
                              title={t('adminTeachers.txLogTitle')}
                            >
                              <History className="h-3 w-3" />
                            </Button>
                            {/* تصدير Excel — per-teacher (N2) */}
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 text-xs gap-1 text-emerald-700 dark:text-foreground hover:bg-emerald-50 dark:hover:bg-emerald-900/30"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleExportTeacher(teacher);
                              }}
                              disabled={exportingTeacherId === teacher.id}
                              title={t('adminTeachers.exportTeacherTitle')}
                            >
                              {exportingTeacherId === teacher.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Download className="h-3 w-3" />
                              )}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {/* Pagination */}
              {pagination && pagination.total_pages > 1 && (
                <div className="flex items-center justify-between p-3 border-t">
                  <Button
                    onClick={() => setPage(Math.max(1, page - 1))}
                    disabled={page <= 1}
                    variant="outline"
                    size="sm"
                    className="h-8"
                  >
                    {isRTL ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
                    <span className="hidden sm:inline ms-1">{t('common.previous') || 'السابق'}</span>
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    {t('common.page')} {page} {t('common.of')} {pagination.total_pages || 1}
                  </span>
                  <Button
                    onClick={() => setPage(Math.min(pagination.total_pages, page + 1))}
                    disabled={page >= pagination.total_pages}
                    variant="outline"
                    size="sm"
                    className="h-8"
                  >
                    <span className="hidden sm:inline me-1">{t('common.next') || 'التالي'}</span>
                    {isRTL ? <ChevronLeft className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* Teacher Detail Modal */}
      <AnimatePresence>
        {selectedTeacherId && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => !detailLoading && setSelectedTeacherId(null)} />
            <motion.div
              className="relative bg-background rounded-2xl shadow-xl border max-w-2xl w-full max-h-[85vh] overflow-y-auto"
              initial={{ scale: 0.95, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 20 }}
              dir={direction}
            >
              {detailLoading ? (
                <div className="flex items-center justify-center py-20">
                  <MascotLoader kind="ai" size={96} />
                </div>
              ) : teacherDetail ? (
                <div className="p-6 space-y-4">
                  {/* Header */}
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-sky-100 text-sky-700 font-bold dark:bg-white/15 dark:border dark:border-border dark:text-foreground dark:bg-white/15 dark:border dark:border-border dark:border dark:border-border">
                        {(teacherDetail.teacher?.name ?? '?').charAt(0)}
                      </div>
                      <div>
                        <h2 className="text-lg font-bold">{teacherDetail.teacher?.name ?? '—'}</h2>
                        <p className="text-xs text-muted-foreground">{teacherDetail.teacher?.email ?? '—'}</p>
                      </div>
                    </div>
                    <button onClick={() => setSelectedTeacherId(null)} className="rounded-full p-2 hover:bg-muted">
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  {/* Account info */}
                  <div className="grid grid-cols-2 gap-3 text-sm">
                    <div>
                      <span className="text-xs text-muted-foreground">{t('common.phone') || 'الهاتف'}</span>
                      <p className="font-medium">{teacherDetail.teacher?.phone || '—'}</p>
                    </div>
                    <div>
                      <span className="text-xs text-muted-foreground">{t('common.status') || 'الحالة'}</span>
                      <Badge variant="secondary" className="mt-0.5">{formatAccountStatus(teacherDetail.teacher?.account_status)}</Badge>
                    </div>
                    <div>
                      <span className="text-xs text-muted-foreground">{t('subjects.subjects') || 'المقررات'}</span>
                      <p className="font-medium">{teacherDetail.teacher?.subject_count ?? 0}</p>
                    </div>
                    <div>
                      <span className="text-xs text-muted-foreground">{t('admin.students') || 'الطلاب'}</span>
                      <p className="font-medium">{teacherDetail.teacher?.student_count ?? 0}</p>
                    </div>
                  </div>

                  {/* Financial summary */}
                  <div className="rounded-lg border p-4 space-y-3 bg-muted/20">
                    <h3 className="text-sm font-semibold flex items-center gap-2">
                      <DollarSign className="h-4 w-4 text-emerald-600 dark:text-foreground" />
                      {t('admin.financialSummary') || 'الملخص المالي'}
                    </h3>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="rounded-lg border bg-background/60 p-3">
                        <p className="text-xs font-medium text-muted-foreground">{t('adminTeachers.finTotal')}</p>
                        <p className="mt-1 font-mono text-lg font-bold tabular-nums">
                          {Number(teacherDetail.financial_summary?.total_earned ?? 0).toFixed(2)}
                        </p>
                        <p className="mt-1 text-[11px] leading-5 text-muted-foreground">{t('adminTeachers.finTotalHint')}</p>
                      </div>
                      <div className="rounded-lg border bg-background/60 p-3">
                        <p className="text-xs font-medium text-muted-foreground">{t('adminTeachers.finAvailable')}</p>
                        <p className="mt-1 font-mono text-lg font-bold tabular-nums text-emerald-700 dark:text-foreground">
                          {Number(teacherDetail.financial_summary?.total_available ?? 0).toFixed(2)}
                        </p>
                        <p className="mt-1 text-[11px] leading-5 text-muted-foreground">{t('adminTeachers.finAvailableHint')}</p>
                      </div>
                      <div className="rounded-lg border bg-background/60 p-3">
                        <p className="text-xs font-medium text-muted-foreground">{t('adminTeachers.finHeld')}</p>
                        <p className="mt-1 font-mono text-lg font-bold tabular-nums text-amber-700 dark:text-foreground">
                          {Number(teacherDetail.financial_summary?.total_held ?? 0).toFixed(2)}
                        </p>
                        <p className="mt-1 text-[11px] leading-5 text-muted-foreground">{t('adminTeachers.finHeldHint')}</p>
                      </div>
                      <div className="rounded-lg border bg-background/60 p-3">
                        <p className="text-xs font-medium text-muted-foreground">{t('adminTeachers.finSettled')}</p>
                        <p className="mt-1 font-mono text-lg font-bold tabular-nums text-sky-700 dark:text-foreground">
                          {Number(teacherDetail.financial_summary?.total_settled ?? 0).toFixed(2)}
                        </p>
                        <p className="mt-1 text-[11px] leading-5 text-muted-foreground">{t('adminTeachers.finSettledHint')}</p>
                      </div>
                    </div>
                    <p className="text-[11px] leading-5 text-muted-foreground">{t('adminTeachers.finIdentity')}</p>
                    <div className="text-xs text-muted-foreground text-center pt-1">
                      {teacherDetail.financial_summary?.transaction_count ?? 0} {t('admin.transactions') || 'معاملة'}
                    </div>
                  </div>

                  {/* Settlement — the transfer is made by hand; this records it.
                      The transfer fee here is the bank/wallet charge for moving
                      the money, NOT the payment gateway fee on the student's
                      payment (that one left the teacher's share at payment time). */}
                  <div className="rounded-lg border p-4 space-y-3">
                    <h3 className="text-sm font-semibold flex items-center gap-2">
                      <HandCoins className="h-4 w-4 text-emerald-600 dark:text-foreground" />
                      {t('adminTeachers.settleInModalTitle')}
                    </h3>
                    <p className="text-[11px] leading-5 text-muted-foreground">{t('adminTeachers.settleInModalHint')}</p>
                    <div className="rounded-lg border bg-background/60 p-3 flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">{t('adminTeachers.settleOutstanding')}</span>
                      <span className="font-mono text-lg font-bold tabular-nums text-emerald-700 dark:text-foreground">
                        {Number(teacherDetail.financial_summary?.total_available ?? 0).toFixed(2)}
                      </span>
                    </div>
                    {/* One line: the fee, its VAT and their total — read-only, from the gateway. */}
                    <div className="flex flex-wrap items-end gap-3">
                      <div className="min-w-[9rem] flex-1">
                        <span className="text-[10px] font-medium text-muted-foreground">{t('adminTeachers.settleFee')}</span>
                        <p className="mt-1 rounded-md border bg-muted/30 px-2 py-1.5 text-sm font-mono tabular-nums">
                          {feeQuote?.available ? Number(feeQuote.fee).toFixed(2) : (feeQuote ? 'غير متاح' : '…')}
                        </p>
                      </div>
                      <div className="min-w-[6rem]">
                        <span className="text-[10px] font-medium text-muted-foreground">{t('adminTeachers.settleVat')}</span>
                        <p className="mt-1 rounded-md border bg-muted/30 px-2 py-1.5 text-sm font-mono tabular-nums">
                          {feeQuote?.available ? Number(feeQuote.vat).toFixed(2) : '—'}
                        </p>
                      </div>
                      <div className="min-w-[6rem]">
                        <span className="text-[10px] font-medium text-muted-foreground">{t('adminTeachers.settleFeeTotal')}</span>
                        <p className="mt-1 rounded-md border bg-muted/30 px-2 py-1.5 text-sm font-mono font-bold tabular-nums">
                          {feeQuote?.available ? Number(feeQuote.total).toFixed(2) : '—'}
                        </p>
                      </div>
                      <label className="min-w-[8rem]">
                        <span className="text-[10px] font-medium text-muted-foreground">{t('adminTeachers.settleBearer')}</span>
                        <select
                          value={settleBearer}
                          onChange={(e) => setSettleBearer(e.target.value === 'teacher' ? 'teacher' : 'platform')}
                          disabled={!feeQuote?.available}
                          className="mt-1 w-full rounded-md border bg-background px-2 py-1.5 text-sm disabled:opacity-60"
                        >
                          <option value="platform">{t('adminTeachers.settleBearerPlatform')}</option>
                          <option value="teacher">{t('adminTeachers.settleBearerTeacher')}</option>
                        </select>
                      </label>
                    </div>
                    {!feeQuote?.available && (
                      <p className="text-[11px] leading-5 text-amber-700 dark:text-amber-400">
                        غير متاح — البوابة مش مفعّلة. التسوية هتتسجل كتسجيل يدوي من غير رقم رسوم.
                      </p>
                    )}
                    <p className="text-[10px] leading-4 text-muted-foreground">{t('adminTeachers.settleFeeHint')}</p>
                    <label className="block">
                      <span className="text-xs font-medium text-muted-foreground">{t('adminTeachers.settleReference')}</span>
                      <input
                        type="text"
                        value={settleReference}
                        onChange={(e) => setSettleReference(e.target.value)}
                        placeholder={t('adminTeachers.settleReferenceHint')}
                        className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm"
                      />
                    </label>
                    {(() => {
                      const available = settleAvailable;
                      const fee = Number(settleFee) || 0;
                      const vat = Number(settleVat) || 0;
                      const previewKey = `${selectedTeacherId}:${available.toFixed(2)}`;
                      const previewReady = !refundPreview.loading && !refundPreview.error && refundPreview.key === previewKey;
                      const refund = previewReady ? refundPreview.refund : 0;
                      const net = Math.round((available - refund - (settleBearer === 'teacher' ? fee + vat : 0)) * 100) / 100;
                      return (
                        <div className="space-y-1">
                          {refundPreview.loading && (
                            <p className="text-[11px] text-muted-foreground">{t('adminTeachers.settleRefundLoading')}</p>
                          )}
                          {refundPreview.error && (
                            <p className="text-[11px] text-red-600 dark:text-rose-300">{t('adminTeachers.settleRefundFailed')}</p>
                          )}
                          {previewReady && refund > 0 && (
                            <p className="text-[11px] text-amber-700 dark:text-amber-300">
                              {t('adminTeachers.settleRefundLine')}: <span className="font-mono tabular-nums">{refund.toFixed(2)}</span>
                            </p>
                          )}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs text-muted-foreground">
                            {t('adminTeachers.settleNet')}: <span className="font-mono font-bold tabular-nums text-foreground">{net.toFixed(2)}</span>
                          </p>
                          <Button
                            size="sm"
                            className="gap-1 bg-emerald-600 text-white hover:bg-emerald-700"
                            disabled={available <= 0 || net <= 0 || !previewReady || settlingTeacherId === selectedTeacherId}
                            onClick={() => {
                              if (!selectedTeacherId || !previewReady) return;
                              void handleSettle(selectedTeacherId, available, {
                                ...(feeQuote?.available ? { transferFee: fee, transferVat: vat } : {}),
                                feeManual: false,
                                feeBearer: settleBearer,
                                refundDeduction: refund,
                                transferReference: settleReference.trim() || undefined,
                              });
                            }}
                          >
                            {settlingTeacherId === selectedTeacherId ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <HandCoins className="h-3 w-3" />
                            )}
                            {t('adminTeachers.settleLabel')}
                          </Button>
                        </div>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Payout methods (masked by default + "show details" for admin) */}
                  <div className="rounded-lg border p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold flex items-center gap-2">
                        <Wallet className="h-4 w-4 text-sky-600 dark:text-foreground" />
                        {t('admin.payoutMethods') || 'طرق الاستلام'}
                      </h3>
                      {(teacherDetail.payout_methods ?? []).length > 0 && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={async () => {
                            // Toggle: if already showing full details, hide them (revert to masked)
                            if (teacherDetail.show_full_details) {
                              setTeacherDetail((prev: Record<string, unknown> | null) => ({
                                ...prev,
                                show_full_details: false,
                                payout_methods: (prev as { payout_methods?: unknown[] })?.payout_methods?.map((pm: any) => ({
                                  ...pm,
                                  details: null, // clear full details → show masked again
                                })),
                              }));
                              return;
                            }
                            // Otherwise fetch + show full details
                            try {
                              const res = await fetch(`/api/admin/teachers/${selectedTeacherId}/payout-details`, { headers: await getCachedAuthHeaders() });
                              const json = await res.json();
                              if (json.success) {
                                setTeacherDetail((prev: Record<string, unknown> | null) => ({ ...prev, payout_methods: json.payout_methods, show_full_details: true }));
                              } else {
                                toast.error(json.error || 'Failed');
                              }
                            } catch (e) { toast.error('Failed'); }
                          }}
                        >
                          {teacherDetail.show_full_details ? (
                            <><EyeOff className="h-3 w-3 me-1" />{t('adminTeachers.hideDetails')}</>
                          ) : (
                            <><Eye className="h-3 w-3 me-1" />{t('admin.showTransferDetails') || 'عرض تفاصيل التحويل'}</>
                          )}
                        </Button>
                      )}
                    </div>
                    {(teacherDetail.payout_methods ?? []).length === 0 ? (
                      <p className="text-xs text-muted-foreground py-2">{t('admin.noPayoutMethods') || 'لا توجد طرق استلام مُسجّلة'}</p>
                    ) : (
                      <div className="space-y-2">
                        {(teacherDetail.payout_methods ?? []).map((pm: any) => (
                          <div key={pm.id} className="flex items-start justify-between text-sm border-b pb-2">
                            <div className="min-w-0 flex-1">
                              <span className="font-medium">{pm.display_label}</span>
                              <span className="text-xs text-muted-foreground ms-2">({pm.method_type})</span>
                              {/* Show masked by default, full details when admin clicks "show details" */}
                              {pm.details ? (
                                <div className="text-xs space-y-1 mt-1 bg-muted/30 rounded p-2">
                                  {Object.entries(pm.details)
                                    .filter(([k]) => k !== 'method_type')
                                    .map(([key, val]) => (
                                      <div key={key} className="flex justify-between gap-2">
                                        <span className="text-muted-foreground">{FIELD_LABELS[key] ? t(FIELD_LABELS[key]) : key}:</span>
                                        <span className="font-semibold break-all text-end" dir="ltr">{String(val)}</span>
                                      </div>
                                    ))}
                                </div>
                              ) : (
                                <div className="text-xs text-muted-foreground font-mono">{pm.details_masked ?? '—'}</div>
                              )}
                              {pm.details_error && (
                                <div className="text-xs text-rose-600 mt-1 dark:text-rose-300">⚠️ {pm.details_error}</div>
                              )}
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {pm.is_default && <Badge variant="secondary" className="text-xs">{t('admin.default') || 'افتراضي'}</Badge>}
                              <Badge variant={pm.is_active ? 'secondary' : 'outline'} className="text-xs">
                                {pm.is_active ? (t('common.active') || 'نشط') : (t('common.inactive') || 'غير نشط')}
                              </Badge>
                              {pm.verified_at ? (
                                <Badge variant="secondary" className="text-xs bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-foreground dark:bg-white/10 dark:border dark:border-border">
                                  <CheckCircle2 className="h-3 w-3 me-1" /> {t('admin.verified') || 'مُوثّق'}
                                </Badge>
                              ) : (
                                <Button variant="outline" size="sm" className="h-6 text-xs" onClick={() => handleVerifyMethod(pm.id)}>
                                  {t('adminTeachers.verifyMethodBtn')}
                                </Button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Recent transactions */}
                  <div className="rounded-lg border p-4 space-y-2">
                    <h3 className="text-sm font-semibold flex items-center gap-2">
                      <Clock className="h-4 w-4 text-amber-600 dark:text-foreground" />
                      {t('admin.recentTransactions') || 'آخر المعاملات'}
                    </h3>
                    {(teacherDetail.recent_transactions ?? []).length === 0 ? (
                      <p className="text-xs text-muted-foreground py-2">{t('admin.noTransactions') || 'لا توجد معاملات'}</p>
                    ) : (
                      <div className="space-y-1">
                        {(teacherDetail.recent_transactions ?? []).map((tx: any) => (
                          <div key={tx.id} className="flex items-center justify-between text-xs border-b py-1">
                            <div className="min-w-0 flex-1">
                              <span className="font-mono">{new Date(tx.created_at).toLocaleDateString('ar-EG-u-nu-latn')}</span>
                              <span className="text-muted-foreground ms-2">{tx.currency}</span>
                            </div>
                            <div className="text-end shrink-0">
                              <span className="font-mono font-semibold text-emerald-700 dark:text-foreground">
                                +{Number(tx.teacher_share).toFixed(2)}
                              </span>
                              <Badge variant="secondary" className="text-xs ms-2">
                                {t('financial.status.' + tx.status) || formatAccountStatus(tx.status)}
                              </Badge>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : null}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── Transactions Log Modal ─── */}
      <AnimatePresence>
        {transactionsModal.open && transactionsModal.teacherId && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => setTransactionsModal({ open: false, teacherId: null, teacherName: null })}
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 10 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-2xl max-h-[80vh] flex flex-col rounded-2xl border bg-background shadow-xl"
              dir={direction}
            >
              {/* Header */}
              <div className="flex items-center justify-between border-b p-5">
                <h3 className="text-lg font-bold flex items-center gap-2">
                  <History className="h-5 w-5 text-sky-600 dark:text-foreground" />
                  {t('adminTeachers.txLogTitle')}
                  {transactionsModal.teacherName && (
                    <span className="text-sm text-muted-foreground">— {transactionsModal.teacherName}</span>
                  )}
                </h3>
                <button
                  onClick={() => setTransactionsModal({ open: false, teacherId: null, teacherName: null })}
                  className="h-8 w-8 rounded-md text-muted-foreground hover:bg-muted"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Body */}
              <div className="flex-1 overflow-y-auto p-5">
                {transactionsLoading ? (
                  <div className="flex items-center justify-center py-12">
                    <MascotLoader kind="ai" size={72} />
                  </div>
                ) : transactions.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-12">
                    <History className="h-12 w-12 text-muted-foreground/40 mb-2" />
                    <p className="text-sm text-muted-foreground">{t('adminTeachers.noTxForTeacher')}</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {transactions.map((tx: any) => (
                      <div key={tx.id} className="rounded-lg border p-3 space-y-2">
                        {/* Row 1: code + status + amount */}
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <button
                            onClick={() => {
                              navigator.clipboard.writeText(tx.transaction_code);
                              toast.success(t('adminTeachers.codeCopied', { code: tx.transaction_code }));
                            }}
                            className="text-xs font-mono text-sky-700 dark:text-foreground hover:underline inline-flex items-center gap-1"
                          >
                            <span className="bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm px-1.5 py-0.5 rounded">
                              {tx.transaction_code}
                            </span>
                            <Copy className="h-2.5 w-2.5" />
                          </button>
                          <Badge variant={tx.status === 'completed' ? 'default' : 'secondary'} className="text-xs">
                            {tx.status_label}
                          </Badge>
                          <span className="text-sm font-mono font-bold">
                            {Number(tx.amount).toFixed(2)} {tx.currency}
                          </span>
                        </div>
                        {/* Row 2: method + dates */}
                        <div className="flex items-center gap-3 text-xs text-muted-foreground flex-wrap">
                          <span className="inline-flex items-center gap-1">
                            <Wallet className="h-3 w-3" />
                            {tx.method_label} ({tx.method_masked})
                          </span>
                          <span>{t('adminTeachers.createdAt', { date: new Date(tx.created_at).toLocaleString('ar-EG-u-nu-latn') })}</span>
                          {tx.executed_at && (
                            <span className="text-emerald-600 dark:text-foreground">
                              {t('adminTeachers.executedAt', { date: new Date(tx.executed_at).toLocaleString('ar-EG-u-nu-latn') })}
                            </span>
                          )}
                        </div>
                        {/* Linked entries */}
                        {tx.linked_entries && tx.linked_entries.length > 0 && (
                          <div className="text-xs text-muted-foreground border-t pt-2">
                            <span className="font-medium">{t('adminTeachers.linkedOps', { count: tx.linked_entries.length })}</span>
                            <div className="mt-1 space-y-0.5">
                              {tx.linked_entries.map((le: any, i: number) => (
                                <div key={i} className="flex justify-between">
                                  <span className="font-mono">{le.order_id?.slice(0, 8)}...</span>
                                  <span className="font-mono">{Number(le.amount_settled).toFixed(2)} {le.currency}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                        {/* Failure reason */}
                        {tx.failure_reason && (
                          <div className="text-xs text-rose-600 dark:text-rose-300">{tx.failure_reason}</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      {confirmDialog}
    </div>
  );
}