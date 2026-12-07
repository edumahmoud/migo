import { ChevronDown, ChevronUp, ChevronsUpDown } from 'lucide-react';
import { TableHead } from '@/components/ui/table';
import { nextDir, type SortDir } from '@/lib/ui/sort';
import { cn } from '@/lib/utils';

/**
 * A table header that sorts. Works the same in RTL and LTR: the arrow is an
 * icon, not a character, and it sits after the label in reading order.
 *
 * The button carries `aria-sort` so a screen reader announces the current
 * column direction.
 */
export function SortableHead({
  label,
  active,
  dir,
  onSort,
  className,
  align = 'start',
  disabled,
  title,
}: {
  label: React.ReactNode;
  /** True when this column is the one the table is sorted by. */
  active: boolean;
  dir: SortDir;
  onSort: (next: SortDir) => void;
  className?: string;
  align?: 'start' | 'center' | 'end';
  /** Set for a column that cannot be sorted (a running balance, for example). */
  disabled?: boolean;
  title?: string;
}) {
  const ariaSort = active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none';
  const Icon = active ? (dir === 'asc' ? ChevronUp : ChevronDown) : ChevronsUpDown;
  const justify = align === 'center' ? 'justify-center' : align === 'end' ? 'justify-end' : 'justify-start';
  if (disabled) {
    return (
      <TableHead className={className} aria-sort="none" title={title}>
        <span className={cn('flex items-center gap-1', justify)}>{label}</span>
      </TableHead>
    );
  }
  return (
    <TableHead className={className} aria-sort={ariaSort} title={title}>
      <button
        type="button"
        onClick={() => onSort(nextDir(active ? dir : null))}
        className={cn(
          'flex w-full items-center gap-1 rounded-sm outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
          justify,
          active ? 'text-foreground' : 'text-muted-foreground',
        )}
      >
        <span className="truncate">{label}</span>
        <Icon className={cn('h-3 w-3 shrink-0', active ? 'opacity-100' : 'opacity-40')} aria-hidden />
      </button>
    </TableHead>
  );
}
