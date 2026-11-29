import { t } from './i18n';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import katexStyles from 'katex/dist/katex.min.css?inline';
import { mac } from './desktop';
import { cachedFormula, rememberFormula, setFormulaPreviewStyles } from './math-render';

if (mac) setFormulaPreviewStyles(katexStyles);

export const MATH_SNIPPETS: ReadonlyArray<{ label: string; preview: string; tex: string }> = [
  { get label() { return t('math.fraction'); }, preview: '\\frac{a}{b}', tex: '\\frac{a}{b}' },
  { get label() { return t('math.subscriptAndSuperscript'); }, preview: 'x_i^n', tex: 'x_{i}^{n}' },
  { get label() { return t('math.root'); }, preview: '\\sqrt{x}', tex: '\\sqrt{x}' },
  { get label() { return t('data.sum'); }, preview: '\\sum_{i=1}^n', tex: '\\sum_{i=1}^{n} x_i' },
  { get label() { return t('math.integral'); }, preview: '\\int_a^b', tex: '\\int_{a}^{b} f(x)\\,dx' },
  { get label() { return t('math.limit'); }, preview: '\\lim_{x\\to 0}', tex: '\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1' },
  { get label() { return t('math.matrix'); }, preview: '\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}', tex: '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}' },
  { get label() { return t('math.systemEquations'); }, preview: '\\begin{cases}x\\\\y\\end{cases}', tex: '\\begin{cases} x + y = 1 \\\\ x - y = 0 \\end{cases}' },
  { get label() { return t('math.partialDerivative'); }, preview: '\\frac{\\partial f}{\\partial x}', tex: '\\frac{\\partial f}{\\partial x}' },
  { get label() { return t('math.greekLetters'); }, preview: '\\alpha,\\beta,\\theta', tex: '\\alpha + \\beta = \\theta' },
];

export function renderKatex(tex: string, displayMode: boolean, validate = false): { html: string; error?: string } {
  const trimmed = tex.trim();
  if (!trimmed) return { html: '' };
  if (!validate) {
    const cached = cachedFormula(trimmed, displayMode);
    if (cached !== undefined) return { html: cached };
  }
  let error: string | undefined;
  if (validate) {
    try {
      katex.renderToString(trimmed, { displayMode, throwOnError: true, strict: 'ignore', trust: false });
    } catch (err) {
      error = err instanceof Error ? err.message : t('math.invalidFormulaSyntax');
    }
  }
  const html = katex.renderToString(trimmed, {
    displayMode,
    throwOnError: false,
    strict: 'ignore',
    trust: false,
  });
  rememberFormula(trimmed, displayMode, html);
  return { html, error };
}

/** Build a Yuque-style interactive TeX formula editing card with live KaTeX preview and quick reference. */
export function buildMathEditorCard(options: {
  initialTex: string;
  onCommit: (tex: string) => void;
  onCancel: () => void;
}): HTMLElement {
  const card = document.createElement('div');
  card.className = 'cm-math-editor-card';

  const previewBar = document.createElement('div');
  previewBar.className = 'cm-math-editor-preview';

  const textarea = document.createElement('textarea');
  textarea.className = 'cm-math-editor-input';
  textarea.rows = Math.max(3, Math.min(8, options.initialTex.split('\n').length + 1));
  textarea.spellcheck = false;
  textarea.placeholder = t('math.formulaPlaceholder', { example: 'E = mc^2', fraction: '\\frac{a}{b}' });
  textarea.value = options.initialTex.trim();

  const cheatsheet = document.createElement('div');
  cheatsheet.className = 'math-cheatsheet';
  cheatsheet.hidden = true;
  for (const snippet of MATH_SNIPPETS) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'math-snippet-btn';
    item.title = snippet.tex;
    const lbl = document.createElement('span');
    lbl.className = 'math-snippet-label';
    lbl.textContent = snippet.label;
    const eq = document.createElement('span');
    eq.className = 'math-snippet-eq';
    eq.innerHTML = renderKatex(snippet.preview, false).html;
    item.append(lbl, eq);
    item.addEventListener('mousedown', e => e.preventDefault());
    item.addEventListener('click', () => {
      const start = textarea.selectionStart ?? textarea.value.length;
      const end = textarea.selectionEnd ?? start;
      const before = textarea.value.slice(0, start);
      const after = textarea.value.slice(end);
      const pad = before && !before.endsWith(' ') && !before.endsWith('\n') ? ' ' : '';
      textarea.value = before + pad + snippet.tex + after;
      const nextPos = start + pad.length + snippet.tex.length;
      textarea.focus();
      textarea.setSelectionRange(nextPos, nextPos);
      refreshPreview();
    });
    cheatsheet.appendChild(item);
  }

  const footer = document.createElement('div');
  footer.className = 'cm-math-editor-footer';

  const helpBtn = document.createElement('button');
  helpBtn.type = 'button';
  helpBtn.className = 'cm-math-help-btn';
  helpBtn.setAttribute('aria-expanded', 'false');
  helpBtn.innerHTML = '<span class="cm-math-help-icon" aria-hidden="true">?</span>';
  const helpLabel = document.createElement('span');
  helpLabel.textContent = t('math.reference');
  helpBtn.append(helpLabel);
  helpBtn.addEventListener('mousedown', e => e.preventDefault());
  helpBtn.addEventListener('click', () => {
    const next = cheatsheet.hidden;
    cheatsheet.hidden = !next;
    helpBtn.setAttribute('aria-expanded', String(next));
    textarea.focus();
  });

  const confirmBtn = document.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className = 'cm-math-confirm-btn';
  confirmBtn.textContent = t('math.applyEnter', { value: mac ? 'Cmd' : 'Ctrl' });
  confirmBtn.addEventListener('mousedown', e => e.preventDefault());
  confirmBtn.addEventListener('click', () => options.onCommit(textarea.value));

  footer.append(helpBtn, confirmBtn);

  function refreshPreview() {
    const tex = textarea.value.trim();
    if (!tex) {
      const badge = document.createElement('span');
      badge.className = 'cm-live-math-empty';
      badge.textContent = t('editor.addTexFormula');
      previewBar.replaceChildren(badge);
      return;
    }
    const { html, error } = renderKatex(tex, true, true);
    const out = document.createElement('div');
    out.className = 'cm-math-preview-eq';
    out.innerHTML = html;
    if (error) {
      const warn = document.createElement('span');
      warn.className = 'cm-math-error-hint';
      warn.textContent = t('math.checkBracketsAndCommandSpelling');
      previewBar.replaceChildren(out, warn);
    } else {
      previewBar.replaceChildren(out);
    }
  }

  textarea.addEventListener('input', refreshPreview);
  textarea.addEventListener('compositionend', refreshPreview);
  textarea.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      options.onCommit(textarea.value);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (textarea.value.trim() === options.initialTex.trim()) options.onCancel();
      else options.onCommit(textarea.value);
    }
  });

  for (const ev of ['mousedown', 'click', 'keydown'] as const) {
    card.addEventListener(ev, event => event.stopPropagation());
  }

  card.append(previewBar, textarea, cheatsheet, footer);
  refreshPreview();
  window.requestAnimationFrame(() => {
    if (!textarea.isConnected) return;
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  });
  return card;
}
