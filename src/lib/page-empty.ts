/**
 * A page that came back from the background is worth reloading only when nothing was painted.
 * Text-only checks are not enough: a video player, a PDF frame or a canvas page can be perfectly
 * alive with no text at all, and reloading it throws the student out of what they were watching.
 */
export function pageLooksEmpty(visibleText: string, hasPaintedContent: boolean): boolean {
  return visibleText.trim().length === 0 && !hasPaintedContent;
}
