import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { inflateSync } from 'node:zlib';

/** Alpha of an 8-bit RGBA, non-interlaced PNG, row by row. */
function alpha(png) {
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  assert.deepEqual([png[24], png[25], png[28]], [8, 6, 0], 'expected 8-bit RGBA without interlacing');
  const chunks = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    if (png.subarray(at + 4, at + 8).toString('latin1') === 'IDAT') chunks.push(png.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(chunks)), stride = width * 4;
  const rows = [];
  let above = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? row[x - 4] : 0, up = above[x], corner = x >= 4 ? above[x - 4] : 0;
      const estimate = left + up - corner;
      const paeth = Math.abs(estimate - left) <= Math.abs(estimate - up) && Math.abs(estimate - left) <= Math.abs(estimate - corner)
        ? left : Math.abs(estimate - up) <= Math.abs(estimate - corner) ? up : corner;
      row[x] += [0, left, up, (left + up) >> 1, paeth][filter];
    }
    rows.push(Array.from({ length: width }, (_, x) => row[x * 4 + 3]));
    above = row;
  }
  return rows;
}

test('I02 · the Windows icon fills its canvas at every size the system draws', () => {
  const file = readFileSync(new URL('../src-tauri/icons/icon.ico', import.meta.url));
  assert.deepEqual([file.readUInt16LE(0), file.readUInt16LE(2)], [0, 1]);
  const sizes = [];
  for (let index = 0; index < file.readUInt16LE(4); index++) {
    const entry = 6 + index * 16, size = file[entry] || 256;
    const rows = alpha(file.subarray(file.readUInt32LE(entry + 12), file.readUInt32LE(entry + 12) + file.readUInt32LE(entry + 8)));
    assert.deepEqual([rows.length, rows[0].length, file[entry + 1] || 256], [size, size, size]);
    // Windows adds no mask or margin of its own. A tile drawn smaller than its canvas looks small beside other apps.
    for (let along = Math.floor(size * 3 / 8); along <= Math.ceil(size * 5 / 8); along++) {
      for (const [edge, value] of [['top', rows[0][along]], ['bottom', rows[size - 1][along]],
        ['left', rows[along][0]], ['right', rows[along][size - 1]]]) {
        assert.ok(value >= 225, `${size}px layer leaves the ${edge} edge transparent at ${along} (alpha ${value})`);
      }
    }
    sizes.push(size);
  }
  // Tauri shows the first layer in development and needs these six for the taskbar, title bar and Explorer.
  assert.equal(sizes[0], 32);
  for (const size of [16, 24, 32, 48, 64, 256]) assert.ok(sizes.includes(size), `missing the ${size}px layer`);
});
