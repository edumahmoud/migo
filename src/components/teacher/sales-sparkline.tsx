'use client';

import type { SalesSeriesPoint } from '@/lib/finance/sales-series';

/**
 * The trend line inside the total-sales card: the same daily sums the figure
 * is built from, drawn small. No axis, no labels — it is a shape, not a chart,
 * and the card already states the figure in words and digits. `preserveAspectRatio`
 * is off so it stretches to the card width without changing its height, and the
 * stroke keeps one pixel weight however wide the card gets.
 */
export default function SalesSparkline({
  points,
  className,
  rtl = false,
}: {
  points: readonly SalesSeriesPoint[];
  className?: string;
  /** Arabic screens read time right to left, so the oldest day starts on the right. */
  rtl?: boolean;
}) {
  if (points.length < 2) return null;
  const ordered = rtl ? [...points].reverse() : points;

  const width = 100;
  const height = 24;
  const pad = 2;
  const values = ordered.map((p) => p.total);
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const step = (width - pad * 2) / (ordered.length - 1);

  const path = ordered
    .map((p, i) => {
      const x = pad + i * step;
      const y = height - pad - ((p.total - min) / span) * (height - pad * 2);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(' ');

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
