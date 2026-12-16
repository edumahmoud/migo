/**
 * The balance change bus.
 *
 * Deliberately a plain module with no React and no 'use client': the hook in use-coin-balance and
 * non-component callers such as the PDF/OCR path both need to fire it, and pulling a client-marked
 * module into those paths is what broke the build.
 */
type Listener = () => void;

const listeners = new Set<Listener>();

/** Tell every mounted reader that the balance may have changed. */
export function notifyCoinsChanged(): void {
  listeners.forEach((listener) => listener());
}

/** Subscribe; returns the unsubscribe function. */
export function onCoinsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
