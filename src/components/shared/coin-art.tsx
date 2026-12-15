'use client';

import { useId } from 'react';

/**
 * Gold coin mark for the Coins screen.
 *
 * Restrained rather than glossy: a flat gold disc, two thin rings, a single soft highlight along the
 * top edge, and an «A» cut into the face as a thin line — engraved, not stamped, so the letter reads
 * at 44px without turning the coin into a badge.
 *
 * Drawn in SVG so it scales cleanly. Decorative by default (`aria-hidden`); pass `label` when the
 * mark is the only thing carrying meaning.
 */

interface CoinProps {
  size?: number;
  className?: string;
  label?: string;
}

export function GoldCoin({ size = 40, className = '', label }: CoinProps) {
  // useId keeps ids identical on server and client, so several coins on a page stay distinct
  // without a module counter (which caused a hydration mismatch).
  const id = `c${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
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
        <linearGradient id={`${id}-metal`} x1="0.18" y1="0" x2="0.82" y2="1">
          <stop offset="0%" stopColor="#F7DA84" />
          <stop offset="48%" stopColor="#E4B441" />
          <stop offset="100%" stopColor="#C48C22" />
        </linearGradient>
      </defs>

      <circle cx="32" cy="32" r="30" fill={`url(#${id}-metal)`} />
      {/* Outer edge */}
      <circle cx="32" cy="32" r="29.5" fill="none" stroke="#A9741A" strokeOpacity="0.45" strokeWidth="1" />
      {/* Inner ring: the only detail on the face */}
      <circle cx="32" cy="32" r="22.5" fill="none" stroke="#A9741A" strokeOpacity="0.45" strokeWidth="1.3" />
      {/* The mark: a thin geometric «A», engraved — darker line with a hairline of light beneath it */}
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path
          d="M25.6 41.4 L32 23.6 L38.4 41.4 M28.7 35.2 H35.3"
          stroke="#8A5A0E"
          strokeOpacity="0.85"
          strokeWidth="2.7"
        />
        <path
          d="M25.6 41.4 L32 23.6 L38.4 41.4 M28.7 35.2 H35.3"
          stroke="#FFF6D8"
          strokeOpacity="0.45"
          strokeWidth="1"
          transform="translate(0 0.9)"
        />
      </g>
      {/* A single soft shine: a light band along the top-left rim and one low-opacity gleam inside it.
          Kept to two shapes at low opacity so the coin reads as metal, not as a glossy token. */}
      <path
        d="M12.5 25.5a22 22 0 0 1 18-13"
        fill="none"
        stroke="#FFF8DF"
        strokeOpacity="0.6"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <ellipse cx="23.5" cy="22.5" rx="8.5" ry="4.6" fill="#FFFFFF" opacity="0.2" transform="rotate(-32 23.5 22.5)" />
    </svg>
  );
}

/**
 * Three coins at different angles, each with its own soft shadow — the motif used beside the balance
 * and on the package cards. No backing tile: the coins sit on the card itself.
 * Decorative: every number it illustrates is written next to it.
 */
export function CoinTrio({ size = 52, className = '' }: { size?: number; className?: string }) {
  const coin = Math.round(size * 0.58);
  return (
    <span
      className={`relative inline-block shrink-0 ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <span className="absolute left-0 top-[30%] -rotate-[22deg] drop-shadow-[0_2px_3px_rgba(120,80,10,0.28)]">
        <GoldCoin size={coin} />
      </span>
      <span className="absolute left-[21%] top-[2%] rotate-[9deg] drop-shadow-[0_3px_5px_rgba(120,80,10,0.32)]">
        <GoldCoin size={coin} />
      </span>
      <span className="absolute left-[42%] top-[26%] rotate-[27deg] drop-shadow-[0_2px_3px_rgba(120,80,10,0.28)]">
        <GoldCoin size={coin} />
      </span>
    </span>
  );
}
