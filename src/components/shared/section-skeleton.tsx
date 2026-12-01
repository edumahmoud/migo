import { Skeleton } from '@/components/ui/skeleton';

/**
 * Placeholder shown while a main screen loads its first data
 * (stat cards + list rows), instead of a blank screen or a lone spinner.
 */
export default function SectionSkeleton({ rows = 5, cards = 4 }: { rows?: number; cards?: number }) {
  return (
    <div className="w-full space-y-4 py-2" role="status" aria-busy="true" aria-live="polite">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-4 w-72 max-w-full" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 pt-2">
        {Array.from({ length: cards }).map((_, i) => (
          <Skeleton key={i} className="h-24 rounded-xl" />
        ))}
      </div>
      <div className="space-y-2 pt-2">
        {Array.from({ length: rows }).map((_, i) => (
          <Skeleton key={i} className="h-16 w-full rounded-xl" />
        ))}
      </div>
    </div>
  );
}
