// Release notes come as plain readable text (the native update dialog shows them as-is), so the
// card parses them into sections here. The older JSON-object form is still accepted.

export type Notes = { fixes: string[]; features: string[]; improvements: string[]; other: string[] };
type Section = keyof Notes;

export const EMPTY: Notes = { fixes: [], features: [], improvements: [], other: [] };

const HEADINGS: { match: RegExp; section: Section }[] = [
  { match: /إصلاح|إصلاحات|fix/i, section: 'fixes' },
  { match: /إضاف|اضاف|جديد|features?|new/i, section: 'features' },
  { match: /تحسين|improvement/i, section: 'improvements' },
];

export function clean(line: string): string {
  return line.replace(/^[\s#*•\-–]+/, '').trim();
}

export function list(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
}

/** Turns the release notes into sections. Accepts the plain-text form (current) and the JSON-object form. */
export function parseNotes(raw: unknown): Notes {
  if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    return { ...EMPTY, fixes: list(o.fixes), features: list(o.features), improvements: list(o.improvements) };
  }
  if (typeof raw !== 'string' || !raw.trim()) return EMPTY;
  const text = raw.trim();
  if (text.startsWith('{')) {
    try {
      return parseNotes(JSON.parse(text));
    } catch {
      // fall through to line parsing
    }
  }
  const out: Notes = { fixes: [], features: [], improvements: [], other: [] };
  let current: Section = 'other';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/logo-sha256/i.test(line)) continue;
    const heading = line.replace(/^#+\s*/, '').replace(/[:：]\s*$/, '');
    const isBullet = /^[-•*–]/.test(line);
    const hit = !isBullet && heading.length <= 40 ? HEADINGS.find((h) => h.match.test(heading)) : undefined;
    if (hit) {
      current = hit.section;
      continue;
    }
    const item = clean(line);
    if (item) out[current].push(item);
  }
  // A release with no headings at all is still a list of changes: show it rather than dropping it.
  if (out.fixes.length === 0 && out.features.length === 0 && out.improvements.length === 0 && out.other.length > 0) {
    return { ...EMPTY, improvements: out.other };
  }
  return out;
}

