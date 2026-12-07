import { ChevronDown, ChevronUp, ChevronsUpDown } from 'lucide-react';
import { nextDir, type SortDir } from '@/lib/ui/sort';
import { cn } from '@/lib/utils';

/**
 * The same sortable header as `SortableHead`, for the plain `<table>` screens
 * (the shadcn table is not used there, and its own header styles would change
 * how those tables look). Arrow is an icon, so RTL and LTR behave the same.
 */
export function SortTh({
  label,
  active,
  dir,
  onSort,
  className,
  align = 'start',
}: {
  label: React.ReactNode;
  active: boolean;
  dir: SortDir;
  onSort: (next: SortDir) => void;
  className?: string;
  align?: 'start' | 'center' | 'end';
}) {
  const ariaSort = active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none';
  const Icon = active ? (dir === 'asc' ? ChevronUp : ChevronDown) : ChevronsUpDown;
  const justify = align === 'center' ? 'justify-center' : align === 'end' ? 'justify-end' : 'justify-start';
  return (
    <th className={className} aria-sort={ariaSort}>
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
    </th>
  );
}
