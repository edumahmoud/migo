'use client';

/**
 * A settings card header that opens and closes its own section.
 *
 * The card keeps its existing markup: the header marks itself with
 * `data-collapsible-header`, and the card element carries `data-collapsible`.
 * Collapsing sets `data-collapsed="true"` on that card, and one CSS rule in
 * globals.css hides every other child. That way a section can be made
 * collapsible without moving its body into another component, and the
 * open/closed choice survives reloads in localStorage.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

const STORAGE_PREFIX = 'attendo.settings.open.';

export interface CollapsibleHeaderProps {
  /** Stable key for the saved open/closed choice. */
  id: string;
  title: string;
  icon?: ReactNode;
  /** First section of a page starts open; every other one starts closed. */
  defaultOpen?: boolean;
  tone?: 'default' | 'danger';
}

export default function CollapsibleHeader({ id, title, icon, defaultOpen = false, tone = 'default' }: CollapsibleHeaderProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(defaultOpen);

  const apply = useCallback((next: boolean) => {
    const card = ref.current?.parentElement;
    if (card) card.setAttribute('data-collapsed', next ? 'false' : 'true');
  }, []);

  useEffect(() => {
    let next = defaultOpen;
    try {
      const saved = window.localStorage.getItem(STORAGE_PREFIX + id);
      if (saved === '1') next = true;
      else if (saved === '0') next = false;
    } catch {
      /* storage can be blocked; the default still applies */
    }
    setOpen(next);
    apply(next);
  }, [id, defaultOpen, apply]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    apply(next);
    try {
      window.localStorage.setItem(STORAGE_PREFIX + id, next ? '1' : '0');
    } catch {
      /* ignore */
    }
  };

  const danger = tone === 'danger';

  return (
    <div
      data-collapsible-header=""
      className={`flex items-center gap-2 border-b px-4 py-2.5 ${
        danger
          ? 'border-rose-200 bg-rose-50/50 dark:border-rose-500/30 dark:bg-rose-500/15'
          : 'bg-muted/30'
      }`}
    >
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 rounded-md text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
      >
        <span className="flex min-w-0 items-center gap-2">
          {icon ? (
            <span
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md ${
                danger
                  ? 'bg-rose-100 dark:border dark:border-border dark:bg-white/15'
                  : 'bg-sky-100 dark:border dark:border-border dark:bg-white/15'
              }`}
            >
              {icon}
            </span>
          ) : null}
          <h3 className={`truncate text-sm font-semibold ${danger ? 'text-rose-700 dark:text-rose-300' : 'text-foreground'}`}>
            {title}
          </h3>
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''} ${
            danger ? 'text-rose-500' : 'text-muted-foreground'
          }`}
        />
      </button>
    </div>
  );
}
