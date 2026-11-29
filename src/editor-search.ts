import {
  SearchCursor, SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery,
  replaceAll, replaceNext, searchKeymap, selectMatches, setSearchQuery,
} from '@codemirror/search';
import { EditorSelection, type EditorState, type Text } from '@codemirror/state';
import { EditorView, runScopeHandlers, type KeyBinding, type Panel, type ViewUpdate } from '@codemirror/view';
import { formatNumber, t } from './i18n';
import type { CountRequest, MatchSpan } from './search-count.worker';

const svgNs = 'http://www.w3.org/2000/svg';

const searchNavigation = new WeakMap<EditorView, (backward: boolean) => boolean>();

function navigateSearch(view: EditorView, backward: boolean) {
  const navigate = searchNavigation.get(view);
  return navigate ? navigate(backward) : (backward ? findPrevious : findNext)(view);
}

export const noteSearchKeymap = searchKeymap.map<KeyBinding>(binding => binding.run === findNext ? {
  ...binding,
  run: view => navigateSearch(view, false),
  shift: view => navigateSearch(view, true),
} : binding);

/** Localization dictionary for CodeMirror search, dialog, autocomplete, and fold UI. */
export function editorPhrases(): Record<string, string> {
  return {
    Find: t('editor.find'),
    Replace: t('editor.replaceWithPlaceholder'),
    next: t('common.next'),
    previous: t('common.previous'),
    all: t('common.selectAll'),
    'match case': t('editor.matchCase'),
    regexp: t('editor.regex'),
    'by word': t('editor.wholeWord'),
    replace: t('editor.replace'),
    'replace all': t('editor.replaceAll'),
    close: t('common.close'),
    'Go to line': t('editor.goToLine'),
    go: t('editor.go'),
    'current match': t('editor.currentMatch'),
    'on line': t('editor.onLine'),
    // CodeMirror replaces its own $ parameter after reading the phrase.
    'replaced match on line $': t('editor.replacedOnLine', { line: '$' }),
    'replaced $ matches': t('editor.replacementTotal', { count: '$' }),
    Completions: t('editor.completions'),
    'Fold line': t('editor.foldLine'),
    'Unfold line': t('editor.unfoldLine'),
    'folded code': t('editor.foldedCode'),
    unfold: t('common.expand'),
    'Folded lines': t('editor.foldedLines'),
    'Unfolded lines': t('editor.unfoldedLines'),
    to: t('editor.lineRangeTo'),
    'Control character': t('editor.controlCharacter'),
  };
}

function makeSvg(size: number, nodes: Array<['path' | 'circle', Record<string, string>]>) {
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of nodes) {
    const child = document.createElementNS(svgNs, tag);
    for (const [key, value] of Object.entries(attrs)) child.setAttribute(key, value);
    svg.appendChild(child);
  }
  return svg;
}

function makeButton(options: {
  name: string;
  className: string;
  label: string;
  title?: string;
  text?: string;
  icon?: SVGSVGElement;
  pressed?: boolean;
  onClick: () => void;
}) {
  const button = document.createElement('button');
  button.type = 'button';
  button.name = options.name;
  button.className = options.className;
  button.setAttribute('aria-label', options.label);
  if (options.title) button.title = options.title;
  if (options.pressed !== undefined) button.setAttribute('aria-pressed', String(options.pressed));
  if (options.icon) button.appendChild(options.icon);
  if (options.text) button.appendChild(document.createTextNode(options.text));
  button.addEventListener('click', options.onClick);
  return button;
}

/** Nolora's Find & Replace panel for CodeMirror 6. */
export function createNoteSearchPanel(view: EditorView): Panel {
  let currentQuery = getSearchQuery(view.state);
  let caseSensitive = currentQuery.caseSensitive;
  let regexp = currentQuery.regexp;
  let wholeWord = currentQuery.wholeWord;

  const searchField = document.createElement('input');
  searchField.type = 'text';
  searchField.name = 'search';
  searchField.className = 'cm-textfield';
  searchField.placeholder = t('editor.findPlaceholder');
  searchField.setAttribute('aria-label', t('editor.findInNote'));
  searchField.setAttribute('main-field', 'true');
  searchField.autocomplete = 'off';
  searchField.spellcheck = false;
  searchField.value = currentQuery.search;

  const replaceField = document.createElement('input');
  replaceField.type = 'text';
  replaceField.name = 'replace';
  replaceField.className = 'cm-textfield';
  replaceField.placeholder = t('editor.replaceWithPlaceholder');
  replaceField.setAttribute('aria-label', t('editor.replaceWith'));
  replaceField.autocomplete = 'off';
  replaceField.spellcheck = false;
  replaceField.value = currentQuery.replace;

  const countLabel = document.createElement('span');
  countLabel.className = 'cm-search-count';
  countLabel.setAttribute('aria-live', 'polite');

  const searchBox = document.createElement('div');
  searchBox.className = 'cm-search-box';
  searchBox.append(
    makeSvg(14, [['circle', { cx: '11', cy: '11', r: '7' }], ['path', { d: 'm20 20-3.5-3.5' }]]),
    searchField,
    countLabel,
  );

  const prevBtn = makeButton({
    name: 'prev',
    className: 'cm-search-icon-btn',
    label: t('common.previous'),
    title: t('common.withShortcut', { label: t('common.previous'), shortcut: 'Shift+Enter' }),
    icon: makeSvg(15, [['path', { d: 'm18 15-6-6-6 6' }]]),
    onClick: () => findPrevious(view),
  });
  const nextBtn = makeButton({
    name: 'next',
    className: 'cm-search-icon-btn',
    label: t('common.next'),
    title: t('common.withShortcut', { label: t('common.next'), shortcut: 'Enter' }),
    icon: makeSvg(15, [['path', { d: 'm6 9 6 6 6-6' }]]),
    onClick: () => findNext(view),
  });
  const selectBtn = makeButton({
    name: 'select',
    className: 'cm-search-btn',
    label: t('editor.selectMatches'),
    text: t('common.selectAll'),
    onClick: selectCountedMatches,
  });

  const actionsGroup = document.createElement('div');
  actionsGroup.className = 'cm-search-actions';
  actionsGroup.append(prevBtn, nextBtn, selectBtn);

  const caseBtn = makeButton({
    name: 'case',
    className: 'cm-search-toggle',
    label: t('editor.matchCase'),
    title: t('editor.matchCase'),
    text: t('editor.matchCase'),
    pressed: caseSensitive,
    onClick: () => {
      caseSensitive = !caseSensitive;
      caseBtn.setAttribute('aria-pressed', String(caseSensitive));
      commit();
    },
  });
  const reBtn = makeButton({
    name: 're',
    className: 'cm-search-toggle',
    label: t('editor.regularExpression'),
    title: t('editor.useRegex'),
    text: t('editor.regex'),
    pressed: regexp,
    onClick: () => {
      regexp = !regexp;
      reBtn.setAttribute('aria-pressed', String(regexp));
      commit();
    },
  });
  const wordBtn = makeButton({
    name: 'word',
    className: 'cm-search-toggle',
    label: t('editor.matchWholeWord'),
    title: t('editor.matchWholeWord'),
    text: t('editor.wholeWord'),
    pressed: wholeWord,
    onClick: () => {
      wholeWord = !wholeWord;
      wordBtn.setAttribute('aria-pressed', String(wholeWord));
      commit();
    },
  });

  const togglesGroup = document.createElement('div');
  togglesGroup.className = 'cm-search-toggles';
  togglesGroup.append(caseBtn, reBtn, wordBtn);

  const closeBtn = makeButton({
    name: 'close',
    className: 'cm-search-close',
    label: t('editor.closeFind'),
    title: t('common.withShortcut', { label: t('common.close'), shortcut: 'Esc' }),
    icon: makeSvg(15, [['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]]),
    onClick: () => closeSearchPanel(view),
  });

  const findRow = document.createElement('div');
  findRow.className = 'cm-search-row';
  findRow.append(searchBox, actionsGroup, togglesGroup, closeBtn);

  const replaceBox = document.createElement('div');
  replaceBox.className = 'cm-search-box';
  replaceBox.append(replaceField);

  const replaceBtn = makeButton({
    name: 'replace',
    className: 'cm-search-btn',
    label: t('editor.replaceCurrentMatch'),
    text: t('editor.replace'),
    onClick: () => replaceNext(view),
  });
  const replaceAllBtn = makeButton({
    name: 'replaceAll',
    className: 'cm-search-btn',
    label: t('editor.replaceAllMatches'),
    text: t('editor.replaceAll'),
    onClick: replaceCountedMatches,
  });

  const replaceActions = document.createElement('div');
  replaceActions.className = 'cm-search-actions';
  replaceActions.append(replaceBtn, replaceAllBtn);

  const replaceRow = document.createElement('div');
  replaceRow.className = 'cm-search-row cm-replace-row';
  replaceRow.hidden = view.state.readOnly;
  replaceRow.append(replaceBox, replaceActions);

  const dom = document.createElement('div');
  dom.className = 'cm-search nolora-search-panel';
  dom.append(findRow, replaceRow);

  const cap = 1000;
  const syncLimit = 32_768;
  let countedQuery: SearchQuery | undefined;
  let counts = new WeakMap<Text, MatchSpan[]>();
  let worker: Worker | undefined;
  let counting: { doc: Text; bySubtree: boolean } | undefined;
  let workerFailed = false;
  let afterCount: (() => void) | undefined;

  function scan(doc: Text, query: SearchQuery, bySubtree: boolean, budget: { remaining: number }): MatchSpan[] | null {
    const cached = query.test ? undefined : counts.get(doc);
    if (cached) return cached;
    const matches: MatchSpan[] = [];
    if (bySubtree && doc.children) {
      let offset = 0;
      for (const child of doc.children) {
        const local = scan(child, query, true, budget);
        if (!local) return null;
        for (const match of local) {
          matches.push({ ...match, from: offset + match.from, to: offset + match.to });
          if (matches.length === cap) break;
        }
        if (matches.length === cap) break;
        offset += child.length + 1;
      }
    } else {
      budget.remaining -= doc.length;
      if (budget.remaining < 0) return null;
      const cursor = query.getCursor(doc);
      while (matches.length < cap) {
        const step = cursor.next();
        if (step.done) break;
        const { from, to } = step.value;
        const precise = !(cursor instanceof SearchCursor) || cursor.value.precise;
        matches.push({ from, to, precise });
      }
    }
    if (!query.test) counts.set(doc, matches);
    return matches;
  }

  function rememberMatches(doc: Text, matches: MatchSpan[], bySubtree: boolean) {
    counts.set(doc, matches);
    if (!bySubtree || !doc.children) return;
    let index = 0;
    let offset = 0;
    for (const child of doc.children) {
      const end = offset + child.length;
      const local: MatchSpan[] = [];
      while (index < matches.length && matches[index].to <= end) {
        const match = matches[index++];
        local.push({ ...match, from: match.from - offset, to: match.to - offset });
      }
      // A capped result may omit matches in this child and everything after it.
      if (matches.length === cap && index === cap) break;
      rememberMatches(child, local, true);
      offset = end + 1;
    }
  }

  function stopCounting() {
    worker?.terminate();
    worker = undefined;
    counting = undefined;
  }

  function workerError() {
    workerFailed = true;
    stopCounting();
    completeCount();
  }

  function countInWorker(doc: Text, query: SearchQuery, bySubtree: boolean) {
    const job = { doc, bySubtree };
    counting = job;
    void import('./search-count.worker?worker&inline').then(({ default: SearchCountWorker }) => {
      if (counting !== job) return;
      if (!worker) {
        const instance = worker = new SearchCountWorker();
        instance.onmessage = ({ data }: MessageEvent<MatchSpan[]>) => {
          if (worker !== instance || !counting) return;
          rememberMatches(counting.doc, data, counting.bySubtree);
          counting = undefined;
          completeCount();
        };
        instance.onerror = event => {
          event.preventDefault();
          if (worker === instance) workerError();
        };
      }
      const { search, caseSensitive, regexp, wholeWord, literal } = query;
      const request: CountRequest = { text: doc.toString(), query: { search, caseSensitive, regexp, wholeWord, literal }, cap };
      worker.postMessage(request);
    }).catch(() => { if (counting === job) workerError(); });
  }

  function matchesIn(doc: Text, query: SearchQuery) {
    if (!countedQuery || countedQuery.search !== query.search || countedQuery.regexp !== query.regexp ||
      countedQuery.caseSensitive !== query.caseSensitive || countedQuery.wholeWord !== query.wholeWord ||
      countedQuery.literal !== query.literal || countedQuery.test !== query.test) {
      countedQuery = query;
      counts = new WeakMap();
      afterCount = undefined;
      if (counting) stopCounting();
    }
    if (counting) return null;
    // Text shares whole-line subtrees between edits. Plain single-line matches cannot span them.
    const bySubtree = !query.regexp && !query.wholeWord && !query.test && !/[\\\r\n]/.test(query.search);
    const matches = scan(doc, query, bySubtree, { remaining: query.test || workerFailed ? Infinity : syncLimit });
    if (!matches) countInWorker(doc, query, bySubtree);
    return matches;
  }

  function disableActions(disabled: boolean) {
    prevBtn.disabled = disabled;
    nextBtn.disabled = disabled;
    selectBtn.disabled = disabled;
    replaceBtn.disabled = disabled;
    replaceAllBtn.disabled = disabled;
  }

  /** Plain matches from this exact document can be reused for all-match commands. */
  function completePlainMatches() {
    if (view.state.doc.length <= syncLimit || currentQuery.regexp || currentQuery.wholeWord || currentQuery.test) return;
    const matches = counts.get(view.state.doc);
    return matches && matches.length < cap ? matches : undefined;
  }

  function selectCountedMatches() {
    const matches = completePlainMatches();
    if (!matches) { selectMatches(view); return; }
    if (!matches.length) return;
    view.dispatch({
      selection: EditorSelection.create(matches.map(({ from, to }) => EditorSelection.range(from, to))),
      userEvent: 'select.search.matches',
    });
  }

  function replaceCountedMatches() {
    const { state } = view;
    if (state.readOnly) return;
    const { literal, replace } = currentQuery;
    const matches = completePlainMatches();
    if (!matches || (!literal && replace.includes('\\'))) { replaceAll(view); return; }
    const insert = state.toText(replace);
    const changes = matches.filter(match => match.precise).map(({ from, to }) => ({ from, to, insert }));
    if (!changes.length) return;
    view.dispatch({
      changes,
      effects: EditorView.announce.of(t('editor.replacedCount', { count: changes.length })),
      userEvent: 'input.replace.all',
    });
  }

  function refreshStats(state: EditorState, query: SearchQuery) {
    countLabel.classList.remove('is-empty', 'is-error');
    if (!query.search || !query.valid) {
      if (counting) stopCounting();
      afterCount = undefined;
      countLabel.textContent = query.search ? t('editor.invalidRegex') : '';
      if (query.search) countLabel.classList.add('is-error');
      disableActions(true);
      return;
    }
    const matches = matchesIn(state.doc, query);
    if (!matches) {
      countLabel.textContent = '';
      disableActions(true);
      return;
    }
    const sel = state.selection.main;
    const total = matches.length;
    const active = matches.findIndex(match => match.from === sel.from && match.to === sel.to) + 1;
    if (total === 0) {
      countLabel.textContent = t('search.noResults');
      countLabel.classList.add('is-empty');
    } else if (total >= cap) {
      const maximum = formatNumber(cap - 1) + '+';
      countLabel.textContent = active ? t('editor.matchPosition', { active, total: maximum })
        : t('editor.matchLimit', { maximum });
    } else {
      countLabel.textContent = active ? t('editor.matchPosition', { active, total: formatNumber(total) })
        : t('editor.matchCount', { count: total });
    }
    disableActions(total === 0);
  }

  function completeCount() {
    refreshStats(view.state, getSearchQuery(view.state));
    if (counting) return;
    const action = afterCount;
    afterCount = undefined;
    action?.();
  }

  function runAfterCount(button: HTMLButtonElement, command: (view: EditorView) => boolean) {
    if (!currentQuery.valid) return command(view);
    const action = () => !button.disabled && command(view);
    if (!counting || countLabel.textContent) return action();
    afterCount = action;
    return true;
  }

  function navigate(backward: boolean) {
    return runAfterCount(backward ? prevBtn : nextBtn, backward ? findPrevious : findNext);
  }

  function commit() {
    const query = new SearchQuery({
      search: searchField.value,
      caseSensitive,
      regexp,
      wholeWord,
      replace: replaceField.value,
    });
    if (!query.eq(currentQuery)) {
      view.dispatch({ effects: setSearchQuery.of(query) });
    }
  }

  function applyQuery(query: SearchQuery) {
    currentQuery = query;
    if (searchField.value !== query.search) searchField.value = query.search;
    if (replaceField.value !== query.replace) replaceField.value = query.replace;
    caseSensitive = query.caseSensitive;
    regexp = query.regexp;
    wholeWord = query.wholeWord;
    caseBtn.setAttribute('aria-pressed', String(caseSensitive));
    reBtn.setAttribute('aria-pressed', String(regexp));
    wordBtn.setAttribute('aria-pressed', String(wholeWord));
  }

  searchField.addEventListener('input', commit);
  searchField.addEventListener('compositionend', commit);
  replaceField.addEventListener('input', commit);
  replaceField.addEventListener('compositionend', commit);

  dom.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (runScopeHandlers(view, event, 'search-panel')) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Enter' && event.target === searchField) {
      event.preventDefault();
      navigate(event.shiftKey);
    } else if (event.key === 'Enter' && event.target === replaceField) {
      event.preventDefault();
      runAfterCount(replaceBtn, replaceNext);
    }
  });

  refreshStats(view.state, currentQuery);

  return {
    dom,
    top: true,
    mount() {
      searchNavigation.set(view, navigate);
      // Phrase reconfiguration can redraw the panel while the user is changing language.
      if (!document.activeElement?.closest('.settings-modal')) {
        searchField.focus();
        searchField.select();
      }
      refreshStats(view.state, getSearchQuery(view.state));
    },
    update(update: ViewUpdate) {
      replaceRow.hidden = update.state.readOnly;
      const latest = getSearchQuery(update.state);
      const queryChanged = !latest.eq(currentQuery);
      if (queryChanged) applyQuery(latest);
      if (queryChanged || update.docChanged || update.selectionSet || update.transactions.some(tr => tr.reconfigured)) {
        refreshStats(update.state, latest);
      }
    },
    destroy() {
      searchNavigation.delete(view);
      stopCounting();
    },
  };
}
