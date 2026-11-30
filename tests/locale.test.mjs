import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { isLocale, matchLocale } from '../src/i18n/index.ts';
import { check } from './properties.mjs';

test('L01 · unsupported preferences fall back to English and preserve the first later supported preference', () => {
  const unsupported = fc.array(fc.constantFrom('pt-BR', 'ru-RU', 'ar', 'hi-IN', 'it_IT', 'unknown', ''), { maxLength: 12 });
  const supported = fc.constantFrom(['en-GB', 'en'], ['ES-mx', 'es'], ['Ja_JP', 'ja'], ['zh-Hant-HK', 'zh-Hant'],
    ['zh_MO', 'zh-Hant'], ['zh-Hans-TW', 'zh-CN'], ['de-AT', 'de'], ['fr-CA', 'fr']);
  check(fc.property(unsupported, supported, supported, (prior, first, second) => {
    assert.equal(matchLocale(prior), 'en');
    assert.equal(matchLocale([...prior, first[0], second[0]]), first[1]);
    assert.equal(isLocale(first[1]), true);
    assert.equal(isLocale('constructor'), false);
  }), { examples: [[['pt-BR'], ['zh-MO', 'zh-Hant'], ['en-US', 'en']]] });
});
