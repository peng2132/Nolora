import { Text } from '@codemirror/state';

type Boundary = { open: boolean; wordsBefore: number };
type Counts = { words: number; boundaries: Boundary[] };
const counts = new WeakMap<Text, Counts>();

// Han is also \p{L}, so the letter run has to exclude CJK or `2024年的计划` collapses into one word.
// A URL comes first so its dots and slashes do not split it into several.
const cjk = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}`;
const wordPattern = new RegExp(
  String.raw`(?:https?:\/\/|www\.)[^\s${cjk}<>"'，。；！？、）】」》]+|[${cjk}]|(?:(?![${cjk}])[\p{L}\p{N}])+`, 'gu');

// CodeMirror shares unchanged subtrees between edits. Counts and fence offsets are local to each subtree.
function summarize(doc: Text): Counts {
  const saved = counts.get(doc);
  if (saved) return saved;
  let words = 0;
  const boundaries: Boundary[] = [];
  if (doc.children) {
    for (const child of doc.children) {
      const part = summarize(child);
      for (const mark of part.boundaries) {
        boundaries.push({ open: mark.open, wordsBefore: words + mark.wordsBefore });
      }
      words += part.words;
    }
  } else {
    for (const it = doc.iterLines(); !it.next().done;) {
      const text = it.value;
      if (/^\x60{3}(?:nolora-block)?$/.test(text)) {
        boundaries.push({ open: text.length > 3, wordsBefore: words });
      }
      words += text.match(wordPattern)?.length ?? 0;
    }
  }
  const result = { words, boundaries };
  counts.set(doc, result);
  return result;
}

export function countWords(source: Text | string) {
  const doc = typeof source === 'string' ? Text.of(source.split(/\r\n?|\n/)) : source;
  const { words, boundaries } = summarize(doc);
  let hidden = 0, start: Boundary | undefined;
  for (const mark of boundaries) {
    if (!start && mark.open) start = mark;
    else if (start && !mark.open) {
      hidden += mark.wordsBefore - start.wordsBefore;
      start = undefined;
    }
  }
  return words - hidden;
}
