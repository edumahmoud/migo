'use client';

import { useId } from 'react';

/**
 * Gold coin artwork for the Coins screen.
 *
 * AttenDo's own drawing: a milled gold disc with an embossed «A», built from SVG shapes rather than
 * an icon font, so it scales cleanly from a 16px inline glyph to a 96px card illustration. The
 * shading is metallic because a coin has to read as metal; the platform's flat sky/teal surfaces are
 * untouched — no gradient is used anywhere except inside this artwork.
 *
 * Decorative by default (`aria-hidden`); pass `label` when the coin is the only thing carrying
 * meaning, so a screen reader still hears what it is.
 */

interface CoinProps {
  size?: number;
  className?: string;
  label?: string;
}

export function GoldCoin({ size = 40, className = '', label }: CoinProps) {
  // useId keeps the gradient ids identical on the server and the client, so hydration matches even
  // with several coins on one page.
  const id = `coin-${useId().replace(/[:]/g, '')}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className={className}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <defs>
        {/* Face: warm gold, lit from the top-left. */}
        <radialGradient id={`${id}-face`} cx="34%" cy="28%" r="78%">
          <stop offset="0%" stopColor="#FFF2B8" />
          <stop offset="38%" stopColor="#F7C948" />
          <stop offset="72%" stopColor="#E0A21B" />
          <stop offset="100%" stopColor="#B4780A" />
        </radialGradient>
        {/* Rim: darker so the disc reads as having thickness. */}
        <linearGradient id={`${id}-rim`} x1="0" y1="0" x2="0.6" y2="1">
          <stop offset="0%" stopColor="#FFE08A" />
          <stop offset="45%" stopColor="#D9A01E" />
          <stop offset="100%" stopColor="#8A5A05" />
        </linearGradient>
        {/* Embossed letter: shadow above, highlight below. */}
        <linearGradient id={`${id}-emboss`} x1="0" y1="0" x2="0.3" y2="1">
          <stop offset="0%" stopColor="#9C6A06" />
          <stop offset="55%" stopColor="#C98F10" />
          <stop offset="100%" stopColor="#FFE79B" />
        </linearGradient>
      </defs>

      {/* Rim */}
      <circle cx="32" cy="32" r="31" fill={`url(#${id}-rim)`} />
      {/* Milled edge: short ticks around the circumference */}
      <g stroke="#8A5A05" strokeWidth="1.1" strokeLinecap="round" opacity="0.55">
        {Array.from({ length: 36 }).map((_, i) => {
          const a = (i * Math.PI * 2) / 36;
          // Rounded: full float precision serialises differently on the server and the client,
          // which shows up as a hydration mismatch on these attributes.
          const r = (n: number) => Math.round(n * 100) / 100;
          const x1 = r(32 + Math.cos(a) * 29.4);
          const y1 = r(32 + Math.sin(a) * 29.4);
          const x2 = r(32 + Math.cos(a) * 31);
          const y2 = r(32 + Math.sin(a) * 31);
          return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} />;
        })}
      </g>
      {/* Raised inner face */}
      <circle cx="32" cy="32" r="26.5" fill={`url(#${id}-face)`} stroke="#8A5A05" strokeWidth="0.9" strokeOpacity="0.35" />
      {/* Top-left specular sheen */}
      <ellipse cx="24" cy="20" rx="12" ry="7.5" fill="#FFFDF0" opacity="0.38" transform="rotate(-28 24 20)" />
      {/* Bottom-right reflected light */}
      <path d="M18 46a17 17 0 0 0 27-4" fill="none" stroke="#FFF3C4" strokeWidth="2.4" strokeLinecap="round" opacity="0.35" />
      {/* Embossed AttenDo «A» */}
      <g transform="translate(32 33)">
        <path
          d="M0 -13 L10.5 12 H5.4 L3.1 6.4 H-3.1 L-5.4 12 H-10.5 Z M0 -3.2 L-1.6 1.6 H1.6 Z"
          fill={`url(#${id}-emboss)`}
          stroke="#7A4E04"
          strokeWidth="0.8"
          strokeLinejoin="round"
        />
      </g>
      {/* Thin outline keeps the coin crisp on white */}
      <circle cx="32" cy="32" r="31" fill="none" stroke="#7A4E04" strokeOpacity="0.5" strokeWidth="1" />
    </svg>
  );
}

/**
 * Three coins stacked with a slight fan, so a package card shows a pile rather than a single disc.
 * Purely decorative: the coin count is always written in text next to it.
 */
export function CoinStack({ size = 72, className = '' }: { size?: number; className?: string }) {
  const coin = Math.round(size * 0.78);
  return (
    <span
      className={`relative inline-flex shrink-0 items-end justify-center ${className}`}
      style={{ width: size, height: Math.round(size * 0.82) }}
      aria-hidden="true"
    >
      {/* back coin, tilted right */}
      <span className="absolute left-[26%] top-[10%] rotate-[18deg] opacity-70">
        <GoldCoin size={coin} />
      </span>
      {/* middle coin, tilted left */}
      <span className="absolute left-[2%] top-[16%] -rotate-[14deg] opacity-85">
        <GoldCoin size={coin} />
      </span>
      {/* front coin, upright and shadowed */}
      <span className="absolute left-[13%] top-0 drop-shadow-[0_5px_7px_rgba(180,120,10,0.35)]">
        <GoldCoin size={coin} />
      </span>
    </span>
  );
}
