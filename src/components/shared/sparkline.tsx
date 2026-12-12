'use client';

/**
 * A small trend line inside a stat card.
 *
 * It draws the numbers it is given and nothing else: no axes, no labels, no
 * invented points. When there is not enough history to draw a shape (fewer
 * than two points, or every value zero) it draws a quiet dashed baseline, so
 * the card looks deliberate instead of empty or wrong.
 */
export default function Sparkline({
  values,
  tone = 'default',
  className,
  height = 28,
}: {
  values: number[];
  /** 'invert' is for a dark card, where the line has to be light. */
  tone?: 'default' | 'invert';
  className?: string;
  height?: number;
}) {
  const width = 96;
  const clean = values.filter((v) => Number.isFinite(v));
  const hasShape = clean.length >= 2 && clean.some((v) => v > 0);

  const stroke = tone === 'invert' ? 'rgba(255,255,255,0.9)' : '#0f766e';
  const fill = tone === 'invert' ? 'rgba(255,255,255,0.22)' : 'rgba(15,118,110,0.14)';
  const muted = tone === 'invert' ? 'rgba(255,255,255,0.45)' : 'currentColor';

  if (!hasShape) {
    return (
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className={className}
        style={{ width: '100%', height }}
        aria-hidden="true"
      >
        <line
          x1="0"
          y1={height - 2}
          x2={width}
          y2={height - 2}
          stroke={muted}
          strokeWidth="1"
          strokeDasharray="3 3"
          opacity={0.5}
        />
      </svg>
    );
  }

  const max = Math.max(...clean, 1);
  const min = Math.min(...clean, 0);
  const span = max - min || 1;
  const step = clean.length > 1 ? width / (clean.length - 1) : width;
  const points = clean.map((v, i) => {
    const x = i * step;
    const y = height - 2 - ((v - min) / span) * (height - 4);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className={className}
      style={{ width: '100%', height }}
      aria-hidden="true"
    >
      <polygon points={`0,${height} ${points.join(' ')} ${width},${height}`} fill={fill} stroke="none" />
      <polyline
        points={points.join(' ')}
        fill="none"
        stroke={stroke}
        strokeWidth="1.75"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
