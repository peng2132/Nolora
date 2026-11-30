import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { createDataBlock, fromTSV, toTSV, viewRecords } from '../src/data-model.ts';
import { blockSource, readBlockSource } from '../src/note-blocks.ts';
import { check } from './properties.mjs';

const ids = ['alpha', 'beta', 'gamma', '旧值'];
const values = fc.oneof(fc.constantFrom(...ids, 'missing', '', null, undefined, false),
  fc.array(fc.constantFrom(...ids, 'missing'), { maxLength: 5 }));
const priority = fc.integer({ min: -3, max: 3 });
const selected = (id, index) => ({ id, name: 'label ' + index, color: 'gray' });
const table = (type, options, rows, descending, secondaryDescending) => ({
  fields: [{ id: 'choice', type, options }, { id: 'priority', type: 'number' }],
  records: rows.map(([choice, priority], id) => ({ id: String(id), values: { choice, priority } })),
  view: { filters: [], sorts: [
    { field: 'choice', descending }, { field: 'priority', descending: secondaryDescending },
  ] },
});

test('D01 · select sorts keep first valid choices, duplicate definitions, empties and stable ties', () => {
  check(fc.property(fc.constantFrom('select', 'multi', 'person'),
    fc.array(fc.constantFrom(...ids), { maxLength: 10 }), fc.array(fc.tuple(values, priority), { maxLength: 45 }),
    fc.boolean(), fc.boolean(), (type, order, rows, descending, secondaryDescending) => {
      const input = table(type, order.map(selected), rows, descending, secondaryDescending);
      const orderInField = value => {
        if (value === undefined || value === null || value === false || value === '' || value?.length === 0) return order.length;
        for (const id of Array.isArray(value) ? value : [value]) {
          const rank = order.indexOf(id);
          if (rank >= 0) return rank;
        }
        return -1;
      };
      // Lexicographic order of the expected keys, plus the original ordinal for stable ties.
      const rank = (value, secondary, index) => [
        (descending ? -1 : 1) * orderInField(value),
        (secondaryDescending ? -1 : 1) * secondary,
        index,
      ];
      const expected = rows.map((row, index) => rank(...row, index)).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
      assert.deepEqual(viewRecords(input, input.view).map(row => row.id), expected.map(key => String(key[2])));
      assert.deepEqual(input.records.map(row => row.id), rows.map((_, i) => String(i)));
    }), { examples: [['multi', ['alpha', 'beta', 'alpha'], [
    [['missing', 'beta', 'alpha'], 0], [['alpha', 'beta'], 2], ['alpha', 2], [null, 0], ['missing', 0],
  ], false, false]] });

  check(fc.property(fc.array(priority, { minLength: 2, maxLength: 30 }), fc.boolean(), (rows, descending) => {
    const input = table('select', [], rows.map(value => [value, 0]), descending, false);
    assert.deepEqual(viewRecords(input, input.view).map(row => row.values.choice),
      [...rows].sort((a, b) => descending ? b - a : a - b));
  }), { examples: [[[10, 2, 10, -1, 4], false]] });
});

test('D02 · sorting never rescans the option definitions from each comparison', () => {
  check(fc.property(fc.integer({ min: 16, max: 128 }), fc.array(fc.nat(), { minLength: 64, maxLength: 240 }), (size, ranks) => {
    let reads = 0;
    const options = Array.from({ length: size }, (_, index) => ({
      ...selected(String(index), index),
      get id() { reads++; return String(index); },
    }));
    const cells = ranks.map(rank => [String(rank % size), 0]);
    const input = table('select', options, cells, false, false);
    assert.deepEqual(viewRecords(input, input.view).map(row => Number(row.values.choice)),
      cells.map(([value]) => Number(value)).sort((a, b) => a - b));
    assert.ok(reads <= options.length * 2, `option IDs read ${reads} times for ${options.length} definitions`);
  }), { numRuns: 30 });
});

test('D03 · tabular clipboard values round-trip through quoting and line ending changes', () => {
  const cell = fc.array(fc.constantFrom('a', '中', '📎', '"', '\t', '\n', ' '), { maxLength: 10 }).map(chars => chars.join(''));
  check(fc.property(fc.array(fc.tuple(cell, cell, cell), { minLength: 1, maxLength: 16 }), rows => {
    assert.deepEqual(fromTSV(toTSV(rows)), rows);
  }), { examples: [[[['带\t制表符', '多\n行', '"quoted"'], ['', '', '']]]] });
});

test('D04 · serializing a table preserves literal replacement tokens in cells', () => {
  const value = fc.array(fc.constantFrom('$$', '$&', '$`', "$'", '"records": []', '中文', '\n', '\\'), {
    minLength: 1, maxLength: 8,
  }).map(parts => parts.join(''));
  check(fc.property(fc.array(value, { minLength: 1, maxLength: 18 }), rows => {
    const block = createDataBlock('grid');
    const field = block.fields[0].id;
    block.records = rows.map((value, index) => ({ id: String(index), values: { [field]: value } }));
    const reopened = readBlockSource(blockSource(block));
    assert.deepEqual(reopened, block);
  }), { examples: [[['$&', '$$', "$'"]]] });
});
