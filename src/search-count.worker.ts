import { SearchCursor, SearchQuery } from '@codemirror/search';
import { Text } from '@codemirror/state';

export type MatchSpan = { from: number; to: number; precise: boolean };
export type CountRequest = {
  text: string;
  query: Omit<ConstructorParameters<typeof SearchQuery>[0], 'test'>;
  cap: number;
};

self.onmessage = ({ data }: MessageEvent<CountRequest>) => {
  const cursor = new SearchQuery(data.query).getCursor(Text.of(data.text.split('\n')));
  const matches: MatchSpan[] = [];
  while (matches.length < data.cap) {
    const step = cursor.next();
    if (step.done) break;
    const { from, to } = step.value;
    const precise = !(cursor instanceof SearchCursor) || cursor.value.precise;
    matches.push({ from, to, precise });
  }
  self.postMessage(matches);
};
