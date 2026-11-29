import { readFileSync, readdirSync } from 'node:fs';
import { parse, TYPE } from '@formatjs/icu-messageformat-parser';

const root = new URL('../', import.meta.url);
const locales = new URL('src/i18n/locales/', root);
const read = (path, base = root) => new TextDecoder('utf-8', { fatal: true })
  .decode(readFileSync(new URL(path, base)));
const languages = JSON.parse(read('src/i18n/languages.json'));
const errors = [];
const signatures = new Map();
const expectedFiles = Object.keys(languages).map(locale => locale + '.json');

for (const path of readdirSync(locales).filter(name => name.endsWith('.json'))) {
  if (!expectedFiles.includes(path)) errors.push(path + ' is not listed in languages.json');
}

function signature(elements, argumentsByType = new Set()) {
  for (const element of elements) {
    if (element.type === TYPE.literal || element.type === TYPE.pound) continue;
    let type = TYPE[element.type];
    if (element.type === TYPE.plural) {
      const exact = Object.keys(element.options).filter(value => value.startsWith('=')).sort();
      type += '/' + element.pluralType + '/' + element.offset + '/' + exact.join(',');
    }
    if (element.type === TYPE.select) type += '/' + Object.keys(element.options).sort().join(',');
    argumentsByType.add(element.value + ':' + type);
    if ('options' in element) {
      for (const option of Object.values(element.options)) signature(option.value, argumentsByType);
    }
  }
  return [...argumentsByType].sort().join(', ');
}

function checkMessage(locale, key, value) {
  try {
    if (typeof value !== 'string' || !value.trim()) throw new Error('empty or non-string translation');
    return signature(parse(value, { ignoreTag: true }));
  } catch (error) {
    errors.push(locale + ' ' + key + ' — ' + error.message);
  }
}

const baseline = JSON.parse(read('zh-CN.json', locales));
for (const [key, value] of Object.entries(baseline)) {
  if (!/^[a-z][A-Za-z0-9]*(?:\.[a-zA-Z][A-Za-z0-9]*)+$/.test(key)) errors.push('Invalid key ' + key);
  signatures.set(key, checkMessage('zh-CN', key, value));
}

for (const path of expectedFiles.filter(path => path !== 'zh-CN.json')) {
  const locale = path.slice(0, -5);
  try {
    if (Intl.getCanonicalLocales(locale)[0] !== locale) throw new Error('expected canonical BCP 47 tag');
    const messages = JSON.parse(read(path, locales));
    for (const [key, expected] of signatures) {
      if (!Object.hasOwn(messages, key)) {
        errors.push(locale + ' missing ' + key);
      } else {
        const actual = checkMessage(locale, key, messages[key]);
        if (actual !== undefined && expected !== undefined && actual !== expected) {
          errors.push(locale + ' ' + key + ' — expected [' + expected + '], found [' + actual + ']');
        }
      }
    }
    for (const key of Object.keys(messages)) {
      if (!signatures.has(key)) errors.push(locale + ' extra ' + key);
    }
  } catch (error) {
    errors.push(path + ' — ' + error.message);
  }
}

const nativeDir = new URL('src-tauri/src/', root);
for (const file of readdirSync(nativeDir).filter(name => name.endsWith('.rs'))) {
  const source = read(file, nativeDir);
  const nativeLabels = /(?:locale\.text\(|dialog_text\(&app,\s*)"([\w.]+)"/g;
  const nativeErrors = /"(error\.[\w.]+)"/g;
  for (const [, key] of source.matchAll(nativeLabels)) {
    if (signatures.get(key) !== '') errors.push(file + ' — native label must exist and take no parameters: ' + key);
  }
  for (const [, key] of source.matchAll(nativeErrors)) {
    if (!signatures.has(key)) errors.push(file + ' missing ' + key);
  }
}
const rustLocales = Array.from(read('locale.rs', nativeDir).matchAll(/^\s+\w+ => "([^"]+)",$/gm), match => match[1]);
if (Object.keys(languages).join() !== rustLocales.join()) errors.push('languages.json and the Rust locale list differ');

if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  console.log(Object.keys(languages).length + ' locales, ' + signatures.size + ' keys each.');
}
