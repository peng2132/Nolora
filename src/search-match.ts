export function literalSearch(query: string) {
  return new RegExp(query.normalize('NFC').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Finds a normalized, caseless match and returns its range in the original UTF-16 text. */
export function searchRange(text: string, pattern: RegExp): { from: number; to: number } | null {
  const normalized = text.normalize('NFC');
  const match = pattern.exec(normalized);
  if (!match?.[0]) return null;
  const from = match.index, to = from + match[0].length;
  if (normalized === text) return { from, to };
  let normalizedFrom = 0;
  let originalFrom = from;
  for (const { segment, index } of segmenter.segment(text)) {
    const next = segment.normalize('NFC');
    const normalizedTo = normalizedFrom + next.length;
    if (from >= normalizedFrom && from < normalizedTo) {
      originalFrom = index + (segment === next ? from - normalizedFrom : 0);
    }
    if (to <= normalizedTo) {
      return { from: originalFrom, to: index + (segment === next ? to - normalizedFrom : segment.length) };
    }
    normalizedFrom = normalizedTo;
  }
  return null;
}
