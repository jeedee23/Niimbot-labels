import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { createLabelsPdf } from '../html/label-pdf.js';
import { labelContent, labelLayouts, fitLabelText } from '../html/label.js';

const fonts = await Promise.all(['Regular', 'Bold'].map(weight =>
  readFile(new URL(`../html/fonts/NotoSansMono-${weight}.ttf`, import.meta.url))));
const drawer = { number: '101', position: 'L21/1', title: 'M3 afstand', description: 'M3 Afstandbussen' };

test('PDF contains one exact 50 x 30 mm page per record with Noto fonts embedded', async () => {
  const bytes = await createLabelsPdf([drawer, { ...drawer, number: '102' }, { ...drawer, number: '103' }], fonts);
  const document = await PDFDocument.load(bytes);
  assert.equal(document.getPageCount(), 3);
  for (const page of document.getPages()) {
    assert.ok(Math.abs(page.getWidth() - 50 * 72 / 25.4) < 0.00001);
    assert.ok(Math.abs(page.getHeight() - 30 * 72 / 25.4) < 0.00001);
  }
  const objects = document.context.enumerateIndirectObjects().map(([, object]) => object.toString()).join('\n');
  assert.match(objects, /NotoSansMono-Regular/);
  assert.match(objects, /NotoSansMono-Bold/);
  assert.match(objects, /FontFile2/);
  assert.doesNotMatch(objects, /LiberationMono|Helvetica|CJK/);
});

test('approved title wrapping and uppercase description match the SVG layout', () => {
  assert.deepEqual(labelContent({ ...drawer, title: 'NOZZLES 0.6 0.8 1.0' }).title, ['NOZZLES 0.6 0.8', '1.0']);
  assert.deepEqual(labelContent(drawer).description, ['M3 AFSTANDBUSSEN']);
  assert.equal(labelContent({ ...drawer, description: 'x'.repeat(200) }).description[1].length, 27);
  assert.match(labelContent({ ...drawer, description: 'x'.repeat(200) }).description[1], /\.\.\.$/);
});

test('empty selections, invalid records and missing glyphs report explicit errors', async () => {
  await assert.rejects(createLabelsPdf([], fonts), /Select at least one/);
  await assert.rejects(createLabelsPdf([{ ...drawer, number: 'x' }], fonts), /valid drawer/);
  await assert.rejects(createLabelsPdf([{ ...drawer, title: '\u{1F527}' }], fonts), /does not support/);
});

test('font download failures reject PDF creation instead of returning a broken download', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 503 });
  try {
    await assert.rejects(createLabelsPdf([drawer]), /Could not load NotoSansMono-.*HTTP 503/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('whole-word fitting preserves words and manual breaks without truncation and rejects impossible text', () => {
  const measure = (value, size) => [...value].length * size * .6;
  const fit = fitLabelText('ARDUINO\nUNO WITH CABLE', { width: 24, height: 27, maximumSize: 4.5 }, measure, 'Title');
  assert.equal(fit.lines.join(' ').replace(/\s+/g, ' '), 'ARDUINO UNO WITH CABLE');
  assert.equal(fit.lines[0], 'ARDUINO');
  assert.ok(fit.size >= 2.5);
  assert.ok(fit.lines.every(line => measure(line, fit.size) <= 24));
  assert.ok(fit.lines.length * fit.lineHeight <= 27);
  assert.throws(() => fitLabelText('x'.repeat(100), { width: 24, height: 27, maximumSize: 4.5 }, measure, 'Title'), /nothing was truncated/);
  assert.throws(() => fitLabelText('word '.repeat(100), { width: 24, height: 27, maximumSize: 4.5 }, measure, 'Title'), /minimum readable/);
  const layouts = labelLayouts({ ...drawer, number: '315', storageType: 'video_box', title: 'ARDUINO UNO WITH CABLE' }, measure);
  assert.equal(layouts.length, 2);
  assert.equal(layouts[0].texts[0].value, '315');
  assert.equal(layouts[0].width, 30);
  assert.equal(layouts[0].height, 50);
});

test('mixed PDF selection generates one drawer page and two rotated video-box pages on the same stock', async () => {
  const video = { ...drawer, number: '315', storageType: 'video_box', title: 'ARDUINO UNO WITH CABLE', description: 'Description\n0123456789\n0123456789' };
  const document = await PDFDocument.load(await createLabelsPdf([drawer, video], fonts));
  assert.equal(document.getPageCount(), 3);
  for (const page of document.getPages()) {
    assert.ok(Math.abs(page.getWidth() - 50 * 72 / 25.4) < 0.00001);
    assert.ok(Math.abs(page.getHeight() - 30 * 72 / 25.4) < 0.00001);
  }
  await assert.rejects(createLabelsPdf([{ ...video, title: 'UNBREAKABLE'.repeat(30) }], fonts), /does not fit/);
  await assert.rejects(createLabelsPdf([{ ...video, storageType: 'closet_drawer' }], fonts), /not been designed/);
});

test('video labels use a bold uppercase title, regular original-case description and no frames', () => {
  const record = { ...drawer, storageType: 'video_box', title: 'Arduino Uno', description: 'Cable Included' };
  const measurements = [];
  const layouts = labelLayouts(record, (value, size, weight) => {
    measurements.push({ value, weight });
    return value.length * size * .6;
  });
  assert.ok(layouts.every(layout => layout.border === null));
  assert.ok(layouts[0].texts.every(item => item.weight === 700));
  assert.equal(layouts[0].texts.slice(1).map(item => item.value).join(' '), 'ARDUINO UNO');
  assert.ok(layouts[1].texts.every(item => item.weight === 400));
  assert.equal(layouts[1].texts.map(item => item.value).join(' '), 'Cable Included');
  assert.ok(measurements.some(item => item.value === 'ARDUINO' && item.weight === 700));
  assert.equal(record.title, 'Arduino Uno');
  assert.ok(labelLayouts(drawer, () => 0)[0].border);
});
