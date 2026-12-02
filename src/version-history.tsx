import { formatDate, formatNumber, t } from './i18n';
import { useEffect, useMemo, useState } from 'react';
import { isolateHistory } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { LoaderCircle } from 'lucide-react';
import { CopyIcon, HistoryIcon, RestoreIcon } from './icons';
import { desktop } from './desktop';
import { compact, lineDiff } from './line-diff';
import { problem, type Version } from './types';
import { Modal } from './ui';

const kinds = { get save() { return t('history.automaticSave'); }, get displaced() { return t('history.replacedDiskVersion'); }, get original() { return t('history.originalEncoding'); } } as const;
const encodings = ['UTF-8', 'GB18030', 'Big5', 'Shift_JIS', 'EUC-KR'] as const;
function versionDate(time: number) {
  return formatDate(time, {
    year: new Date(time).getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function size(bytes: number) {
  const power = bytes < 1024 ? 0 : bytes < 1024 ** 2 ? 1 : 2;
  return formatNumber(bytes / 1024 ** power, {
    style: 'unit', unit: ['byte', 'kilobyte', 'megabyte'][power],
    minimumFractionDigits: power ? 1 : 0, maximumFractionDigits: power ? 1 : 0,
  });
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
  const [loaded, setLoaded] = useState<{ version: Version; encoding: string; text: string } | null>(null);
  const text = loaded && loaded.version === chosen && loaded.encoding === encoding ? loaded.text : null;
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
    if (!open || !chosen) { setLoaded(null); return; }
    let live = true;
    setError('');
    desktop.readVersion(session, path, chosen.id, chosen.kind === 'original' && encoding ? encoding : undefined)
      .then(value => { if (live) setLoaded({ version: chosen, encoding, text: value }); }, failure => { if (live) setError(problem(failure).message); });
    return () => { live = false; };
  }, [open, chosen, encoding, session, path]);

  const diff = useMemo(() => text === null ? null : lineDiff(current, text), [current, text]);
  const shown = useMemo(() => diff ? compact(diff.lines) : [], [diff]);
  const changed = text !== null && text !== current;
  const counts = useMemo(() => {
    if (!diff || diff.approximate) return null;
    let added = 0, removed = 0;
    for (const line of diff.lines) {
      if (line.kind === 'add') added++;
      if (line.kind === 'remove') removed++;
    }
    return { added, removed };
  }, [diff]);

  async function restore() {
    const editor = view();
    if (!editor || text === null || editor.state.readOnly || editor.composing) return;
    replaceText(editor, text);
    onOpenChange(false);
    try {
      await save();
      notify(t('history.restoredVersion', { date: versionDate(chosen!.time) }));
    } catch (failure) { notify(problem(failure).message); }
  }

  return <Modal open={open} onOpenChange={onOpenChange} title={t('note.history')} className="history-modal">
    <div className="history-layout">
      <div className="history-list" role="listbox" aria-label={t('history.versions')}>
        {versions === null && !error && <p className="history-empty"><LoaderCircle size={14} className="spin" /> {t('common.reading')}</p>}
        {versions?.length === 0 && <p className="history-empty">{t('history.noVersionsSavedYetSavedVersionsNote')}</p>}
        {versions?.map(version => <button type="button" role="option" key={version.id} aria-selected={chosen?.id === version.id}
          onClick={() => { setChosen(version); setEncoding(''); }}>
          <strong>{versionDate(version.time)}</strong>
          <small>{kinds[version.kind]} · {size(version.bytes)}</small>
        </button>)}
      </div>
      <div className="history-preview">
        {error && <p className="field-error" role="alert">{error}</p>}
        {chosen && <div className="history-toolbar">
          {chosen.kind === 'original' && <label className="history-encoding">{t('history.encoding')}
            <select value={encoding} onChange={event => setEncoding(event.target.value)}>
              <option value="">{t('history.detectAutomatically')}</option>
              {encodings.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>}
          <span id="history-restore-summary" className="history-legend" role="status">{diff && (
            !changed ? t('history.identicalCurrentContent') : writable
              ? counts ? t('history.restoreChanges', counts) : t('history.restoreLarge')
              : <><ins>{t('history.inVersion')}</ins> <del>{t('history.inCurrentVersion')}</del>{diff.approximate && t('history.manyChangesGroupedByParagraph')}</>
          )}</span>
          <button type="button" className="button" disabled={text === null}
            onClick={() => void desktop.copyText(text ?? '').then(() => notify(t('history.fullTextCopied')), failure => notify(problem(failure).message))}>
            <CopyIcon size={14} />{t('history.copyFullText')}</button>
          {writable && <button type="button" className="button primary" aria-describedby="history-restore-summary" disabled={text === null || !changed} onClick={() => void restore()}>
            <RestoreIcon size={14} />{t('history.restoreVersion')}</button>}
        </div>}
        <pre className="history-diff" aria-label={t('history.differencesFromCurrentContent')}>
          {text === null ? chosen ? <LoaderCircle size={14} className="spin" /> : <HistoryIcon size={16} />
            : !changed ? text : shown.map((line, index) => line === null ? <span key={index} className="diff-gap">⋯</span>
              : <span key={index} className={'diff-' + line.kind}>{line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '− ' : '  '}{line.text}{'\n'}</span>)}
        </pre>
      </div>
    </div>
  </Modal>;
}
