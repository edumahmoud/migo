/**
 * Typed confirmation helper for destructive dialogs.
 *
 * A dialog that asks the user to type a word (e.g. "DELETE") before a
 * destructive action must compare the typed text exactly. Surrounding
 * whitespace is ignored so a stray space does not silently block the
 * action, but the word itself is case-sensitive on purpose: the user
 * has to type what the hint shows.
 */
export function isConfirmTextValid(typed: string, required?: string | null): boolean {
  if (!required) return true;
  return typed.trim() === required;
}
