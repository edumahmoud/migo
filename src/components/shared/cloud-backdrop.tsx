'use client';

/**
 * CloudBackdrop — soft clouds drifting behind the loading book, so the book reads
 * as flying on the clouds. Sits behind the loader in the app's startup screen.
 *
 * Pure CSS/SVG: no images, no network requests, nothing that can delay the load.
 * Colours come from the platform's sky/teal palette, at low opacity so the book
 * stays the focus. `prefers-reduced-motion` gets a still cloud layer instead of a
 * drift, and the layer is decorative only (`aria-hidden`).
 */

import type { CSSProperties } from 'react';

const CLOUD_PATH =
  'M22 48Q10 48 10 37Q10 27 22 26Q24 12 39 12Q49 3 62 12Q75 5 86 17Q103 15 107 30Q119 33 116 43Q113 50 100 50Z';

/** left: starting x (% of viewport width) · y: vertical position (%) · w: width (px) · d: seconds to cross · delay: stagger. */
const CLOUDS: Array<{ y: number; w: number; d: number; delay: number; opacity: number; tone: 'light' | 'mid' }> = [
  { y: 8, w: 260, d: 62, delay: -6, opacity: 0.55, tone: 'light' },
  { y: 24, w: 180, d: 44, delay: -26, opacity: 0.45, tone: 'mid' },
  { y: 40, w: 320, d: 78, delay: -48, opacity: 0.5, tone: 'light' },
  { y: 58, w: 150, d: 38, delay: -12, opacity: 0.4, tone: 'mid' },
  { y: 72, w: 240, d: 58, delay: -36, opacity: 0.5, tone: 'light' },
  { y: 86, w: 200, d: 50, delay: -20, opacity: 0.42, tone: 'mid' },
];

export default function CloudBackdrop() {
  return (
    <div aria-hidden="true" className="cb-layer pointer-events-none absolute inset-0 overflow-hidden">
      <style>{`
        @keyframes cb-drift {
          from { transform: translate3d(-35vw, 0, 0); }
          to   { transform: translate3d(115vw, 0, 0); }
        }
        .cb-cloud {
          position: absolute;
          left: 0;
          animation-name: cb-drift;
          animation-timing-function: linear;
          animation-iteration-count: infinite;
          will-change: transform;
        }
        @media (prefers-reduced-motion: reduce) {
          .cb-cloud { animation: none; }
          .cb-cloud:nth-child(1) { transform: translate3d(4vw, 0, 0); }
          .cb-cloud:nth-child(2) { transform: translate3d(62vw, 0, 0); }
          .cb-cloud:nth-child(3) { transform: translate3d(24vw, 0, 0); }
          .cb-cloud:nth-child(4) { transform: translate3d(78vw, 0, 0); }
          .cb-cloud:nth-child(5) { transform: translate3d(12vw, 0, 0); }
          .cb-cloud:nth-child(6) { transform: translate3d(52vw, 0, 0); }
        }
      `}</style>
      {CLOUDS.map((c, i) => {
        const style = {
          top: `${c.y}%`,
          width: c.w,
          height: Math.round(c.w * 0.42),
          opacity: c.opacity,
          animationDuration: `${c.d}s`,
          animationDelay: `${c.delay}s`,
        } as CSSProperties;
        return (
          <svg
            key={i}
            className="cb-cloud"
            style={style}
            viewBox="0 0 126 52"
            preserveAspectRatio="none"
            data-cloud={i}
          >
            <path
              d={CLOUD_PATH}
              fill={c.tone === 'light' ? '#e0f2fe' : '#bae6fd'}
              stroke="#bae6fd"
              strokeWidth="1"
              strokeOpacity="0.5"
            />
          </svg>
        );
      })}
    </div>
  );
}
