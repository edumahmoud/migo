'use client';

/**
 * TeacherFinanceFilters — the «تصفية النتائج» card.
 *
 * Collapsible: the header toggles the body, so the finance page opens on the
 * numbers instead of four empty fields. When the card is closed and a filter is
 * applied, the header says how many are active and still offers «مسح»، so a
 * filter can never be left on out of sight.
 *
 * The date fields are native date inputs: they are pinned LTR so Chrome shows its
 * yyyy-mm-dd segments instead of an empty right-aligned box in an RTL page.
 *
 * Display only: the parent owns the filter state and the request it builds.
 */

import { useState } from 'react';
import { ChevronDown, Filter, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTranslations } from '@/i18n/use-translations';

export interface SubjectOption {
  subject_id: string;
  subject_name: string;
}

interface Props {
  dateFrom: string;
  dateTo: string;
  subjectFilter: string;
  statusFilter: string;
  onDateFrom: (v: string) => void;
  onDateTo: (v: string) => void;
  onSubject: (v: string) => void;
  onStatus: (v: string) => void;
  subjectOptions: SubjectOption[];
  statusOptions: string[];
  hasActiveFilters: boolean;
  activeCount: number;
  onClear: () => void;
  defaultOpen?: boolean;
}

export default function TeacherFinanceFilters({
  dateFrom, dateTo, subjectFilter, statusFilter,
  onDateFrom, onDateTo, onSubject, onStatus,
  subjectOptions, statusOptions, hasActiveFilters, activeCount, onClear, defaultOpen = false,
}: Props) {
  const { t } = useTranslations();
  const [open, setOpen] = useState(defaultOpen);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="flex min-w-0 flex-1 items-center gap-2 text-start"
          >
            <Filter className="h-4 w-4 shrink-0 text-muted-foreground" />
            <CardTitle className="text-base">{t('financial.filters.title')}</CardTitle>
            {hasActiveFilters && (
              <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-800 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground">
                {t('financial.filters.activeCount', { count: activeCount })}
              </span>
            )}
            <ChevronDown className={`ms-auto h-4 w-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
          {hasActiveFilters && (
            <Button onClick={onClear} variant="ghost" size="sm" className="h-8 shrink-0">
              <X className="h-3.5 w-3.5 me-1" />
              {t('financial.filters.clear')}
            </Button>
          )}
        </div>
      </CardHeader>
      {open && (
        <CardContent>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="fin-date-from">
                {t('financial.filters.dateFrom')}
              </label>
              <Input
                id="fin-date-from"
                type="date"
                dir="ltr"
                value={dateFrom}
                onChange={(e) => onDateFrom(e.target.value)}
                className="h-9 text-start [color-scheme:light] dark:[color-scheme:dark]"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="fin-date-to">
                {t('financial.filters.dateTo')}
              </label>
              <Input
                id="fin-date-to"
                type="date"
                dir="ltr"
                value={dateTo}
                onChange={(e) => onDateTo(e.target.value)}
                className="h-9 text-start [color-scheme:light] dark:[color-scheme:dark]"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {t('financial.filters.subject')}
              </label>
              <Select value={subjectFilter} onValueChange={onSubject}>
                <SelectTrigger className="h-9">
                  <SelectValue placeholder={t('financial.filters.allSubjects')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('financial.filters.allSubjects')}</SelectItem>
                  {subjectOptions.map((s) => (
                    <SelectItem key={s.subject_id} value={s.subject_id}>
                      {s.subject_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {t('financial.filters.status')}
              </label>
              <Select value={statusFilter} onValueChange={onStatus}>
                <SelectTrigger className="h-9">
                  <SelectValue placeholder={t('financial.filters.allStatuses')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('financial.filters.allStatuses')}</SelectItem>
                  {statusOptions.map((s) => (
                    <SelectItem key={s} value={s}>
                      {t(`financial.status.${s}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      )}
    </Card>
  );
}
