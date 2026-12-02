export type DiffLine = { kind: 'same' | 'add' | 'remove'; text: string };

/** Above this many line pairs the middle of two texts is shown as removed then added, not matched line by line. */
const budget = 4_000_000;

/**
 * The lines of `before` and `after` as one list, marking those only in `after` as added and those
 * only in `before` as removed (longest common subsequence). Equal heads and tails are matched
 * first, so editing one paragraph of a long note stays cheap.
 */
export function lineDiff(before: string, after: string): { lines: DiffLine[]; approximate: boolean } {
  const a = before ? before.split('\n') : [], b = after ? after.split('\n') : [];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail);
  const lines: DiffLine[] = a.slice(0, head).map(text => ({ kind: 'same', text }));
  let approximate = false;
  if (x.length * y.length > budget) {
    approximate = true;
    for (const text of x) lines.push({ kind: 'remove', text });
    for (const text of y) lines.push({ kind: 'add', text });
  } else {
    // table[i][j]: the common length of x[i..] and y[j..], in one flat array.
    const width = y.length + 1;
    const table = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        table[i * width + j] = x[i] === y[j] ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { lines.push({ kind: 'same', text: x[i] }); i++; j++; }
      else if (j < y.length && (i === x.length || table[i * width + j + 1] >= table[(i + 1) * width + j])) lines.push({ kind: 'add', text: y[j++] });
      else lines.push({ kind: 'remove', text: x[i++] });
    }
  }
  for (let i = a.length - tail; i < a.length; i++) lines.push({ kind: 'same', text: a[i] });
  return { lines, approximate };
}

/** Only the changed lines and `context` lines around each, with `null` where unchanged lines were left out. */
export function compact(lines: DiffLine[], context = 3): (DiffLine | null)[] {
  const keep = new Uint8Array(lines.length);
  lines.forEach((line, index) => {
    if (line.kind === 'same') return;
    for (let k = Math.max(0, index - context); k <= Math.min(lines.length - 1, index + context); k++) keep[k] = 1;
  });
  const result: (DiffLine | null)[] = [];
  lines.forEach((line, index) => {
    if (keep[index]) result.push(line);
    else if (result[result.length - 1] !== null) result.push(null);
  });
  return result;
}
