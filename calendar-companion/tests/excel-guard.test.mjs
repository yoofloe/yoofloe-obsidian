import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';
import { utils, write } from 'xlsx';

const built = await build({ entryPoints: [fileURLToPath(new URL('../src/excel-guard.ts', import.meta.url))],
  bundle: true, format: 'cjs', write: false, platform: 'browser' });
const ctx = { module: { exports: {} }, TextDecoder };
vm.runInNewContext(built.outputFiles[0].text, ctx);
const { checkWorkbook } = ctx.module.exports;
const MiB = 1024 * 1024;

function sample(bookType, compression = true, count = 1) {
  const wb = utils.book_new();
  for (let i = 0; i < count; i++) {
    utils.book_append_sheet(wb, utils.aoa_to_sheet([['Name', 'Total'], ['Łódź', 12], ['검토', 0]]), 'Sheet' + (i + 1));
  }
  return write(wb, { type: 'array', bookType, compression });
}

function directory(data) {
  const end = data.length - 22;
  const rows = [];
  for (let p = data.readUInt32LE(end + 16); p < end;) {
    const length = data.readUInt16LE(p + 28);
    rows.push({ p, start: data.readUInt32LE(p + 42), length });
    p += 46 + length + data.readUInt16LE(p + 30) + data.readUInt16LE(p + 32);
  }
  return rows;
}

test('Excel preflight accepts stored, deflated and legacy workbooks without mutating their bytes', () => {
  for (const ext of ['xlsx', 'xlsb', 'xls']) for (const deflate of [false, true]) {
    const bytes = sample(ext, deflate, 2), before = bytes.slice(0);
    checkWorkbook(bytes, ext);
    assert.deepEqual(bytes, before);
    for (const other of ['xlsx', 'xlsb', 'xls']) if (ext !== other) assert.throws(() => checkWorkbook(bytes, other));
  }
});

test('rejects short or damaged containers, size overruns and excessive sheet counts', () => {
  const bytes = sample('xls');
  const bad = bytes.slice(0);
  new Uint8Array(bad)[2] ^= 1;
  for (const value of [bad, bytes.slice(0, -1), new ArrayBuffer(4 * MiB + 1)]) assert.throws(() => checkWorkbook(value, 'xls'));
  const zip = sample('xlsx');
  for (const value of [zip.slice(0, -1), zip.slice(0, 20), new ArrayBuffer(8 * MiB + 1)])
    assert.throws(() => checkWorkbook(value, 'xlsx'));
  checkWorkbook(sample('xlsx', true, 32), 'xlsx');
  assert.throws(() => checkWorkbook(sample('xlsb', true, 33), 'xlsb'), /sheet limit/);
});

test('rejects inconsistent ZIP offsets, flags, sizes, duplicate names, traversal and ZIP64', () => {
  const sampleBytes = sample('xlsx', true, 2);
  function reject(change, reason) {
    const bytes = sampleBytes.slice(0), data = Buffer.from(bytes);
    change(data, directory(data), data.length - 22);
    assert.throws(() => checkWorkbook(bytes, 'xlsx'), reason);
  }
  reject((data, _, end) => { data.writeUInt16LE(513, end + 8); data.writeUInt16LE(513, end + 10); });
  reject((data, [{ p }]) => data.writeUInt32LE(0xffffffff, p + 42));
  reject((data, [{ p }]) => data.writeUInt16LE(45, p + 6));
  reject((data, [{ p, start }]) => { data.writeUInt16LE(1, p + 8); data.writeUInt16LE(1, start + 6); });
  reject((data, [{ start }]) => data.writeUInt32LE(1, start + 18));
  reject((data, [{ start }]) => { data[start + 30] ^= 2; });
  reject((data, [{ p, start }]) => { data.write('../', p + 46); data.write('../', start + 30); });
  reject((data, [a, b]) => { data.writeUInt32LE(a.start, b.p + 42); });
  reject((data, rows) => {
    const [a, b] = rows.filter(({ p, length }) => data.toString('utf8', p + 46, p + 46 + length).includes('/worksheets/'));
    data.copy(data, b.p + 46, a.p + 46, a.p + 46 + a.length);
    data.copy(data, b.start + 30, a.p + 46, a.p + 46 + a.length);
  });
  const expand = (n, size) => (data, rows) => {
    for (const { p, start } of rows.slice(0, n)) {
      data.writeUInt32LE(size, p + 24);
      data.writeUInt32LE(size, start + 22);
    }
  };
  reject(expand(1, 8 * MiB + 1), /expanded size/);
  reject(expand(5, 7 * MiB), /expanded size/);
});

test('ZIP streaming descriptors must match the central directory', () => {
  const data = Buffer.from(sample('xlsx'));
  const central = data.readUInt32LE(data.length - 6);
  const { p, start } = directory(data).at(-1);
  data.writeUInt16LE(8, start + 6);
  data.writeUInt16LE(8, p + 8);
  data.fill(0, start + 14, start + 26);
  const bytes = new ArrayBuffer(data.length + 16), joined = Buffer.from(bytes);
  data.copy(joined, 0, 0, central);
  joined.writeUInt32LE(0x08074b50, central);
  data.copy(joined, central + 4, p + 16, p + 28);
  data.copy(joined, central + 16, central);
  joined.writeUInt32LE(central + 16, joined.length - 6);
  checkWorkbook(bytes, 'xlsx');
  joined[central + 4] ^= 1;
  assert.throws(() => checkWorkbook(bytes, 'xlsx'));
});
