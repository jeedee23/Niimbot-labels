import test from 'node:test';
import assert from 'node:assert/strict';
import { createDrawerFilter } from '../html/search.js';

const drawers = Array.from({ length: 210 }, (_, index) => ({
  number: String(index + 1).padStart(3, '0'),
  position: `L${Math.floor(index / 5) + 1}/${index % 5 + 1}`,
  title: 'M3 screws',
  description: 'Stainless steel',
  remark: 'Size 90-96',
  link: '',
  searchTag: ['hardware', 'INOX']
}));
const numbers = query => drawers.filter(createDrawerFilter(query)).map(drawer => drawer.number);

test('drawer range includes both endpoints and matches numbers rather than content', () => {
  const expected = ['090', '091', '092', '093', '094', '095', '096'];
  for (const query of ['90-96', '090-096', ' 90 - 096 ']) {
    assert.deepEqual(numbers(query), expected);
  }
});

test('links are included in content search', () => {
  const record = { ...drawers[0], link: 'https://example.com/data-sheet' };
  assert.ok(createDrawerFilter('EXAMPLE.com')(record));
  assert.ok(createDrawerFilter('"data-sheet" screws')(record));
});

test('range handles single drawers, boundaries, and empty or reversed intervals', () => {
  assert.deepEqual(numbers('96-96'), ['096']);
  assert.deepEqual(numbers('0-2'), ['001', '002']);
  assert.deepEqual(numbers('209-999'), ['209', '210']);
  assert.deepEqual(numbers('211-220'), []);
  assert.deepEqual(numbers('96-90'), []);
  assert.equal(numbers('1-210').length, 210);
});

test('ordinary case-insensitive multiword and field searches are unchanged', () => {
  for (const query of ['', '  ', 'SCREWS inox', 'steel hardware', 'Size 90-96']) {
    assert.equal(numbers(query).length, 210);
  }
  assert.deepEqual(numbers('L19/1'), ['091']);
  assert.deepEqual(numbers('096'), ['096']);
  assert.deepEqual(numbers('missing'), []);
  assert.equal(numbers('90-').length, 210);
});

test('mini matches actual contents across storage types, not storage metadata', () => {
  const records = [
    { ...drawers[0], storageType: 'mini125' },
    { ...drawers[1], storageType: 'mini125', title: 'Mini USB cables' },
    { ...drawers[2], storageType: 'video_box', searchTag: ['mini'] },
    { ...drawers[3], storageType: 'long250', remark: 'Mini connectors' },
    { ...drawers[4], storageType: 'closet_drawer', description: 'Mini switches' }
  ];
  assert.deepEqual(records.filter(createDrawerFilter('MINI')).map(drawer => drawer.number),
    ['002', '003', '004', '005']);
});

test('quoted substrings are literal, case-insensitive and combined with AND', () => {
  const record = { ...drawers[0], title: 'Volledig', description: 'LED strip warm white',
    remark: '', searchTag: [] };
  for (const query of ['"led"', '"LED" "ig"', '"warm white" strip', 'strip "warm white"']) {
    assert.ok(createDrawerFilter(query)(record), query);
  }
  for (const query of ['"led" "missing"', '"warm  white"', '"white warm"', '"warm*white"']) {
    assert.equal(createDrawerFilter(query)(record), false, query);
  }
  const embedded = { ...record, description: '' };
  assert.ok(createDrawerFilter('"led" "ig"')(embedded));
  assert.equal(createDrawerFilter('"led "')(embedded), false);
  assert.ok(createDrawerFilter('"led "')(record));
});

test('quoted phrases stay within individual fields and preserve whitespace', () => {
  assert.equal(numbers('"screws Stainless"').length, 0);
  assert.equal(numbers('"Stainless steel"').length, 210);
  assert.equal(numbers('"Stainless steel "').length, 0);
  assert.equal(numbers('" Stainless steel"').length, 0);
  assert.equal(numbers('"90-96"').length, 210);
  assert.equal(numbers('"hardware INOX"').length, 0);
});

test('empty quotes are ignored and an unfinished quote searches the phrase typed so far', () => {
  assert.equal(numbers('""').length, 210);
  assert.equal(numbers('"" screws').length, 210);
  assert.equal(numbers('"Stainless steel').length, 210);
  assert.equal(numbers('"missing phrase').length, 0);
});
