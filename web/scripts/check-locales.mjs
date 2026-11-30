#!/usr/bin/env node
/*
 * Checks every site locale against the English template:
 *   - same keys and shapes everywhere (page, ui, notes, notebook)
 *   - the same HTML tags inside each string (CJK pages compare with the Chinese in index.html)
 *   - every [[link]] in the sample notes resolves to a note title
 *   - the search demo query finds at least three notes
 *   - CJK display headings carry no punctuation
 * Usage: node scripts/check-locales.mjs [code ...]
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = async code => (await import(pathToFileURL(join(root, 'src/locales', `${code}.js`)).href)).default;
const { languages } = await import(pathToFileURL(join(root, 'src/locales/index.js')).href);

const html = readFileSync(join(root, 'index.html'), 'utf8');
const zhPage = {};
for (const m of html.matchAll(/<(\w+)([^>]*?)data-i18n="([^"]+)"([^>]*)>([\s\S]*?)<\/\1>/g)) zhPage[m[3]] ??= m[5];

const en = await load('en');
const headings = ['hero.title', 'stars.title', 'write.title', 'search.title', 'local.title', 'catalog.title', 'dl.title'];
const tagNames = value => (String(value).match(/<([a-z][a-z0-9]*)\b/gi) || []).map(t => t.slice(1).toLowerCase()).sort().join(',');

function shape(value) {
  if (typeof value === 'function') return 'function';
  if (Array.isArray(value)) return `array(${value.length})`;
  if (value && typeof value === 'object') return 'object';
  return typeof value;
}
function compare(a, b, path, errors) {
  if (shape(a) !== shape(b)) { errors.push(`${path}: expected ${shape(a)}, got ${shape(b)}`); return; }
  if (Array.isArray(a)) a.forEach((item, i) => compare(item, b[i], `${path}[${i}]`, errors));
  else if (a && typeof a === 'object') {
    for (const key of Object.keys(a)) {
      if (!(key in b)) errors.push(`${path}.${key}: missing`);
      else compare(a[key], b[key], `${path}.${key}`, errors);
    }
    for (const key of Object.keys(b)) if (!(key in a)) errors.push(`${path}.${key}: not in the template`);
  }
}

const wanted = process.argv.slice(2);
let failed = false;
for (const { code, script } of languages) {
  if (wanted.length && !wanted.includes(code)) continue;
  const locale = await load(code);
  const errors = [], warnings = [];

  const template = { ...en, page: code === 'zh-CN' ? {} : en.page };
  compare(template, locale, code, errors);

  if (code !== 'zh-CN') {
    for (const key of Object.keys(en.page)) {
      const value = locale.page[key];
      if (typeof value !== 'string' || !value.trim()) continue;
      const reference = script === 'cjk' && zhPage[key] !== undefined ? zhPage[key] : en.page[key];
      const latinHeading = script === 'latin' && headings.includes(key);
      if (!latinHeading && tagNames(value) !== tagNames(reference)) {
        warnings.push(`page.${key}: tags [${tagNames(value)}] differ from reference [${tagNames(reference)}]`);
      }
      if (code !== 'en' && value === en.page[key] && /[a-z]{4,}/i.test(value.replace(/<[^>]+>/g, '')) && !['dl.fine', 'cat.8', 'local.colSize'].includes(key)) {
        warnings.push(`page.${key}: identical to English`);
      }
    }
    if (script === 'cjk') {
      for (const key of headings) {
        const text = String(locale.page[key] ?? '').replace(/<[^>]+>/g, '');
        if (/[，。、！？：；,.!?]/.test(text)) errors.push(`page.${key}: CJK heading has punctuation: ${text}`);
      }
    }
  }

  // Notebook: links resolve, bodies render.
  try {
    const nb = locale.notebook;
    const names = new Set(Object.values(nb.names).map(name => name.toLowerCase()));
    for (const [key, body] of Object.entries(nb.bodies)) {
      const text = body(nb.names, '```nolora-block\n{}\n```');
      if (typeof text !== 'string' || !text.startsWith('# ')) errors.push(`notebook.bodies.${key}: must return Markdown starting with "# "`);
      for (const m of text.matchAll(/\[\[([^\]]+)\]\]/g)) {
        const target = m[1].split('|')[0].split('#')[0].trim().toLowerCase();
        const inCode = /```(rust|typescript)[\s\S]*?```/.test(text) && text.split('```').some((part, i) => i % 2 === 1 && part.includes(m[0]));
        if (!inCode && !names.has(target)) errors.push(`notebook.bodies.${key}: [[${m[1]}]] does not match any notebook.names value`);
      }
      if (key === 'lensing' && !text.includes('\\theta_E')) errors.push('notebook.bodies.lensing: LaTeX lost its backslashes');
    }
    const lengths = { 'mind.collectItems': 3, 'mind.organizeItems': 3, 'mind.linkItems': 3, 'mind.reviewItems': 2, 'books.items': 6, 'release.items': 6 };
    for (const [path, n] of Object.entries(lengths)) {
      const value = path.split('.').reduce((o, k) => o?.[k], nb);
      if (!Array.isArray(value) || value.length !== n) errors.push(`notebook.${path}: needs ${n} entries`);
    }
  } catch (error) { errors.push(`notebook: ${error.message}`); }

  // Constellation and search demo.
  if (locale.notes?.length !== 18) errors.push('notes: needs 18 entries');
  const query = String(locale.ui?.searchDemo ?? '').toLowerCase();
  const hits = (locale.notes || []).filter(n => [n.title, n.text, ...(n.tags || [])].some(v => String(v).toLowerCase().includes(query))).length;
  if (hits < 3) errors.push(`ui.searchDemo "${locale.ui?.searchDemo}" matches ${hits} notes; needs at least 3`);
  try { if (!String(locale.ui.cardLinked(3)).includes('<b>3</b>')) errors.push('ui.cardLinked must wrap the number in <b>'); } catch { errors.push('ui.cardLinked must be a function'); }

  const status = errors.length ? 'FAIL' : 'ok';
  if (errors.length) failed = true;
  console.log(`${status.padEnd(4)} ${code}${warnings.length ? ` (${warnings.length} warnings)` : ''}`);
  for (const error of errors) console.log(`  ✗ ${error}`);
  for (const warning of warnings) console.log(`  · ${warning}`);
}
process.exit(failed ? 1 : 0);
