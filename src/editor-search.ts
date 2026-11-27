import {
  SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery,
  replaceAll, replaceNext, selectMatches, setSearchQuery,
} from '@codemirror/search';
import type { EditorState } from '@codemirror/state';
import { runScopeHandlers, type EditorView, type Panel, type ViewUpdate } from '@codemirror/view';

const svgNs = 'http://www.w3.org/2000/svg';

/** Localization dictionary for CodeMirror search, dialog, autocomplete, and fold UI. */
export const editorPhrases: Record<string, string> = {
  Find: '查找…',
  Replace: '替换为…',
  next: '下一个',
  previous: '上一个',
  all: '全选',
  'match case': '区分大小写',
  regexp: '正则',
  'by word': '全词',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'Go to line': '跳转到行',
  go: '跳转',
  'current match': '当前匹配',
  'on line': '位于第',
  'replaced match on line $': '已替换第 $ 行的匹配项',
  'replaced $ matches': '已替换 $ 处匹配',
  Completions: '补全建议',
  'Fold line': '折叠此行',
  'Unfold line': '展开此行',
  'folded code': '已折叠代码',
  unfold: '展开',
  'Folded lines': '已折叠行',
  'Unfolded lines': '已展开行',
  to: '至',
  'Control character': '控制字符',
};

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

/** Custom Nolora-styled Chinese Find & Replace panel for CodeMirror 6. */
export function createNoteSearchPanel(view: EditorView): Panel {
  let currentQuery = getSearchQuery(view.state);
  let caseSensitive = currentQuery.caseSensitive;
  let regexp = currentQuery.regexp;
  let wholeWord = currentQuery.wholeWord;

  const searchField = document.createElement('input');
  searchField.type = 'text';
  searchField.name = 'search';
  searchField.className = 'cm-textfield';
  searchField.placeholder = '在笔记中查找…';
  searchField.setAttribute('aria-label', '在笔记中查找');
  searchField.setAttribute('main-field', 'true');
  searchField.autocomplete = 'off';
  searchField.spellcheck = false;
  searchField.value = currentQuery.search;

  const replaceField = document.createElement('input');
  replaceField.type = 'text';
  replaceField.name = 'replace';
  replaceField.className = 'cm-textfield';
  replaceField.placeholder = '替换为…';
  replaceField.setAttribute('aria-label', '替换为');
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
    label: '上一个',
    title: '上一个 (Shift+Enter)',
    icon: makeSvg(15, [['path', { d: 'm18 15-6-6-6 6' }]]),
    onClick: () => findPrevious(view),
  });
  const nextBtn = makeButton({
    name: 'next',
    className: 'cm-search-icon-btn',
    label: '下一个',
    title: '下一个 (Enter)',
    icon: makeSvg(15, [['path', { d: 'm6 9 6 6 6-6' }]]),
    onClick: () => findNext(view),
  });
  const selectBtn = makeButton({
    name: 'select',
    className: 'cm-search-btn',
    label: '全选匹配',
    text: '全选',
    onClick: () => selectMatches(view),
  });

  const actionsGroup = document.createElement('div');
  actionsGroup.className = 'cm-search-actions';
  actionsGroup.append(prevBtn, nextBtn, selectBtn);

  const caseBtn = makeButton({
    name: 'case',
    className: 'cm-search-toggle',
    label: '区分大小写',
    title: '区分大小写',
    text: '区分大小写',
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
    label: '正则表达式',
    title: '使用正则表达式',
    text: '正则',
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
    label: '全词匹配',
    title: '全词匹配',
    text: '全词',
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
    label: '关闭查找',
    title: '关闭 (Esc)',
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
    label: '替换当前匹配',
    text: '替换',
    onClick: () => replaceNext(view),
  });
  const replaceAllBtn = makeButton({
    name: 'replaceAll',
    className: 'cm-search-btn',
    label: '替换全部匹配',
    text: '全部替换',
    onClick: () => replaceAll(view),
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

  function refreshStats(state: EditorState, query: SearchQuery) {
    countLabel.classList.remove('is-empty', 'is-error');
    if (!query.search) {
      countLabel.textContent = '';
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      selectBtn.disabled = true;
      replaceBtn.disabled = true;
      replaceAllBtn.disabled = true;
      return;
    }
    if (!query.valid) {
      countLabel.textContent = '正则有误';
      countLabel.classList.add('is-error');
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      selectBtn.disabled = true;
      replaceBtn.disabled = true;
      replaceAllBtn.disabled = true;
      return;
    }
    const sel = state.selection.main;
    const cursor = query.getCursor(state.doc);
    const cap = 1000;
    let total = 0;
    let active = 0;
    let step = cursor.next();
    while (!step.done) {
      total++;
      if (!active && step.value.from === sel.from && step.value.to === sel.to) {
        active = total;
      }
      if (total >= cap) break;
      step = cursor.next();
    }
    if (total === 0) {
      countLabel.textContent = '无结果';
      countLabel.classList.add('is-empty');
    } else if (total >= cap) {
      countLabel.textContent = active ? `${active} / 999+` : '999+ 项';
    } else {
      countLabel.textContent = active ? `${active} / ${total}` : `共 ${total} 项`;
    }
    const empty = total === 0;
    prevBtn.disabled = empty;
    nextBtn.disabled = empty;
    selectBtn.disabled = empty;
    replaceBtn.disabled = empty;
    replaceAllBtn.disabled = empty;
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
      refreshStats(view.state, query);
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
      (event.shiftKey ? findPrevious : findNext)(view);
    } else if (event.key === 'Enter' && event.target === replaceField) {
      event.preventDefault();
      replaceNext(view);
    }
  });

  refreshStats(view.state, currentQuery);

  return {
    dom,
    top: true,
    mount() {
      searchField.focus();
      searchField.select();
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
  };
}
