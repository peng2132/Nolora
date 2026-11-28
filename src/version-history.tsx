import { useEffect, useMemo, useState } from 'react';
import { isolateHistory } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { LoaderCircle } from 'lucide-react';
import { CopyIcon, HistoryIcon, RestoreIcon } from './icons';
import { desktop } from './desktop';
import { compact, lineDiff } from './line-diff';
import { problem, type Version } from './types';
import { Modal } from './ui';

const kinds = { save: '自动保存', displaced: '被覆盖的磁盘版本', original: '原始编码副本' } as const;
const encodings = ['UTF-8', 'GB18030', 'Big5', 'Shift_JIS', 'EUC-KR'] as const;
const when = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const year = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

function size(bytes: number) {
  return bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';
}

/** Replaces the editor's text with `text` as one undoable edit, changing only the span that differs. */
export function replaceText(view: EditorView, text: string) {
  const current = view.state.doc.toString();
  let start = 0;
  while (start < current.length && start < text.length && current.charCodeAt(start) === text.charCodeAt(start)) start++;
  let end = 0;
  while (end < current.length - start && end < text.length - start
    && current.charCodeAt(current.length - 1 - end) === text.charCodeAt(text.length - 1 - end)) end++;
  if (start === current.length && start === text.length) return;
  view.dispatch({
    changes: { from: start, to: current.length - end, insert: text.slice(start, text.length - end) },
    userEvent: 'input', annotations: isolateHistory.of('full'), scrollIntoView: true,
  });
}

/** The stored versions of the open note: browse them, compare one with the text now, bring one back. */
export function VersionHistory({ open, onOpenChange, session, path, view, writable, save, notify }: {
  open: boolean; onOpenChange: (open: boolean) => void; session: string; path: string;
  view: () => EditorView | null; writable: boolean; save: () => Promise<void>; notify: (message: string) => void;
}) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [chosen, setChosen] = useState<Version | null>(null);
  const [encoding, setEncoding] = useState('');
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [current, setCurrent] = useState('');

  useEffect(() => {
    if (!open) return;
    let live = true;
    setVersions(null);
    setChosen(null);
    setError('');
    setCurrent(view()?.state.doc.toString() ?? '');
    desktop.versions(session, path).then(list => {
      if (!live) return;
      setVersions(list);
      setChosen(list[0] ?? null);
    }, failure => { if (live) setError(problem(failure).message); });
    return () => { live = false; };
    // The note shown is the one open when the dialog opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, session, path]);

  useEffect(() => {
    if (!chosen) { setText(null); return; }
    let live = true;
    setText(null);
    desktop.readVersion(session, path, chosen.id, chosen.kind === 'original' && encoding ? encoding : undefined)
      .then(value => { if (live) setText(value); }, failure => { if (live) setError(problem(failure).message); });
    return () => { live = false; };
  }, [chosen, encoding, session, path]);

  const diff = useMemo(() => text === null ? null : lineDiff(current, text), [current, text]);
  const shown = useMemo(() => diff ? compact(diff.lines) : [], [diff]);
  const changed = !!diff?.lines.some(line => line.kind !== 'same');

  async function restore() {
    const editor = view();
    if (!editor || text === null || editor.state.readOnly || editor.composing) return;
    replaceText(editor, text);
    onOpenChange(false);
    try {
      await save();
      notify('已恢复到 ' + when.format(chosen!.time) + ' 的版本，可以用撤销退回');
    } catch (failure) { notify(problem(failure).message); }
  }

  return <Modal open={open} onOpenChange={onOpenChange} title="历史版本" className="history-modal">
    <div className="history-layout">
      <div className="history-list" role="listbox" aria-label="版本">
        {versions === null && !error && <p className="history-empty"><LoaderCircle size={14} className="spin" /> 正在读取…</p>}
        {versions?.length === 0 && <p className="history-empty">还没有保存过的版本。笔记保存后会在这里留下记录。</p>}
        {versions?.map(version => <button type="button" role="option" key={version.id} aria-selected={chosen?.id === version.id}
          onClick={() => { setChosen(version); setEncoding(''); }}>
          <strong>{(new Date(version.time).getFullYear() === new Date().getFullYear() ? when : year).format(version.time)}</strong>
          <small>{kinds[version.kind]} · {size(version.bytes)}</small>
        </button>)}
      </div>
      <div className="history-preview">
        {error && <p className="field-error" role="alert">{error}</p>}
        {chosen && <div className="history-toolbar">
          {chosen.kind === 'original' && <label className="history-encoding">编码
            <select value={encoding} onChange={event => setEncoding(event.target.value)}>
              <option value="">自动识别</option>
              {encodings.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>}
          <span className="history-legend">{diff ? changed ? <><ins>+ 此版本有</ins> <del>− 当前有</del></> : '与当前内容相同' : ''}
            {diff?.approximate ? ' · 改动较多，按段落显示' : ''}</span>
          <button type="button" className="button" disabled={text === null}
            onClick={() => void desktop.copyText(text ?? '').then(() => notify('已复制此版本的全文'), failure => notify(problem(failure).message))}>
            <CopyIcon size={14} />复制全文</button>
          {writable && <button type="button" className="button primary" disabled={text === null || !changed} onClick={() => void restore()}>
            <RestoreIcon size={14} />恢复此版本</button>}
        </div>}
        <pre className="history-diff" aria-label="与当前内容的差异">
          {text === null ? chosen ? <LoaderCircle size={14} className="spin" /> : <HistoryIcon size={16} />
            : !changed ? text : shown.map((line, index) => line === null ? <span key={index} className="diff-gap">⋯</span>
              : <span key={index} className={'diff-' + line.kind}>{line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '− ' : '  '}{line.text}{'\n'}</span>)}
        </pre>
      </div>
    </div>
  </Modal>;
}
