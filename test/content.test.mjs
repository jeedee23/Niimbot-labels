import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, mkdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { runInNewContext } from 'node:vm';
import { createApp } from '../server.mjs';
import { contentFields, applyContentUpdates, validateInventory, validateContentUpdates, appendRemark } from '../lib/inventory-schema.mjs';
import { storageFlags } from '../html/storage.js';

const inventory = () => Array.from({ length: 331 }, (_, index) => ({
  number: String(index + 1).padStart(3, '0'),
  position: `L${Math.floor(index / 5) + 1}/${index % 5 + 1}`,
  title: `Title ${index}`, description: ` Description ${index}\n `,
  searchTag: [` tag ${index} `], remark: `Remark ${index}`, link: `https://example.com/${index}`, photo: null, sourceLabel: `Original ${index}`,
  storageType: 'mini125', ...storageFlags('mini125')
}));
const snapshot = drawer => Object.fromEntries(contentFields.map(field => [field, structuredClone(drawer[field])]));
const swap = drawers => ({ updates: [
  { number: '001', base: snapshot(drawers[0]), changes: { ...snapshot(drawers[1]), remark: appendRemark(drawers[1].remark, 'Swapped with 002') } },
  { number: '002', base: snapshot(drawers[1]), changes: { ...snapshot(drawers[0]), remark: appendRemark(drawers[0].remark, 'Swapped with 001') } }
] });
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1kAAAAASUVORK5CYII=';

test('browser cloning keeps copied content and conflict bases independent of remark edits', async () => {
  const app = await readFile(new URL('../html/app.js', import.meta.url), 'utf8');
  const source = app.match(/function clone\(value\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(source);
  const clone = runInNewContext(`${source}; clone`, { structuredClone });
  const original = { title: 'Original', remark: 'Keep this remark', searchTag: ['tag'] };
  const base = clone(original);
  const changes = clone(base);
  changes.remark = appendRemark(changes.remark, 'Copied to 002');
  changes.searchTag.push('new');
  assert.deepEqual(base, original);
  assert.notEqual(changes, base);
  assert.notEqual(changes.searchTag, base.searchTag);
  const clipboard = clone(original);
  const paste = clone(clipboard);
  paste.remark = appendRemark(paste.remark, 'Copied from 001');
  paste.title = 'Reviewed';
  assert.deepEqual(clipboard, original);
  const drawers = inventory();
  const sourceBase = snapshot(drawers[0]);
  const sourceChanges = clone(sourceBase);
  sourceChanges.remark = appendRemark(sourceChanges.remark, 'Copied to 002');
  const changesToPaste = clone(snapshot(drawers[0]));
  changesToPaste.remark = appendRemark(changesToPaste.remark, 'Copied from 001');
  changesToPaste.title = 'Reviewed';
  const payload = { operation: 'copy', updates: [
    { number: '002', base: snapshot(drawers[1]), changes: changesToPaste },
    { number: '001', base: sourceBase, changes: sourceChanges }
  ] };
  applyContentUpdates(drawers, payload);
  assert.equal(drawers[1].title, 'Reviewed');
  assert.equal(drawers[0].remark, appendRemark(sourceBase.remark, 'Copied to 002'));
});

test('swap exchanges all content including uploaded photos without moving drawer identity', () => {
  const drawers = inventory();
  drawers[0].photo = `images/drawer_001_${'a'.repeat(32)}.png`;
  const before = structuredClone(drawers);
  applyContentUpdates(drawers, swap(drawers));
  assert.deepEqual(snapshot(drawers[0]), swap(before).updates[0].changes);
  assert.deepEqual(snapshot(drawers[1]), swap(before).updates[1].changes);
  for (const index of [0, 1]) {
    for (const field of ['number', 'position', 'sourceLabel']) assert.equal(drawers[index][field], before[index][field]);
  }
  assert.equal(validateInventory(drawers), drawers);
});

test('conflict in second drawer prevents mutation of either drawer', () => {
  const drawers = inventory();
  const payload = swap(drawers);
  drawers[1].remark = 'Concurrent edit';
  const before = structuredClone(drawers);
  assert.throws(() => applyContentUpdates(drawers, payload), error => error.status === 409);
  assert.deepEqual(drawers, before);
});

test('same-drawer swaps, partial exchanges, identity edits and invalid photos are rejected', () => {
  const drawers = inventory();
  for (const change of [
    payload => { payload.updates[1].number = '001'; },
    payload => { payload.updates[1].changes.title = 'Not exchanged'; },
    payload => { payload.updates[0].changes.number = '003'; },
    payload => { payload.updates[0].changes.photo = '../secret.jpg'; }
  ]) {
    const payload = swap(drawers);
    change(payload);
    assert.throws(() => validateContentUpdates(payload), error => error.status === 400);
  }
});

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'niimbot-content-'));
  const path = join(directory, 'drawers.json');
  const htmlPath = join(directory, 'html');
  await mkdir(join(htmlPath, 'images'), { recursive: true });
  const drawers = inventory();
  await writeFile(path, JSON.stringify(drawers));
  const app = createApp({ inventoryPath: path, htmlPath });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    app.close();
    app.closeAllConnections();
    await once(app, 'close');
    await rm(directory, { recursive: true });
  });
  return {
    drawers, path, htmlPath,
    send: payload => fetch(`http://127.0.0.1:${app.address().port}/api/content`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    })
  };
}

test('local swap persists both drawers in a single atomic file replacement', async t => {
  const f = await fixture(t);
  const response = await f.send(swap(f.drawers));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).drawers.length, 2);
  const disk = JSON.parse(await readFile(f.path, 'utf8'));
  assert.deepEqual(snapshot(disk[0]), swap(f.drawers).updates[0].changes);
  assert.deepEqual(snapshot(disk[1]), swap(f.drawers).updates[1].changes);
});

test('local paste persists retained photo bytes even after its source photo has gone', async t => {
  const f = await fixture(t);
  const content = snapshot(f.drawers[0]);
  content.photo = `images/drawer_001_${'a'.repeat(32)}.png`;
  const payload = {
    updates: [{ number: '002', base: snapshot(f.drawers[1]), changes: content }],
    image: { type: 'image/png', content: png }
  };
  const response = await f.send(payload);
  assert.equal(response.status, 200);
  const saved = (await response.json()).drawers[0];
  assert.equal(saved.title, content.title);
  assert.match(saved.photo, /^images\/drawer_002_/);
  assert.deepEqual(await readFile(join(f.htmlPath, saved.photo)), Buffer.from(png, 'base64'));
  assert.equal(validateInventory(JSON.parse(await readFile(f.path, 'utf8'))).length, 331);
});

test('failed local paste removes staged image and leaves inventory unchanged', async t => {
  const f = await fixture(t);
  const base = snapshot(f.drawers[1]);
  base.title = 'Stale';
  const changes = snapshot(f.drawers[0]);
  changes.photo = `images/drawer_001_${'a'.repeat(32)}.png`;
  assert.equal((await f.send({ updates: [{ number: '002', base, changes }], image: { type: 'image/png', content: png } })).status, 409);
  assert.deepEqual(JSON.parse(await readFile(f.path, 'utf8')), f.drawers);
  assert.deepEqual(await readdir(join(f.htmlPath, 'images')), []);
});

test('reviewed copy saves destination edits and both history notes atomically', async t => {
  const f = await fixture(t);
  const source = snapshot(f.drawers[0]);
  const destination = snapshot(f.drawers[1]);
  const payload = { operation: 'copy', updates: [
    { number: '002', base: destination, changes: { ...source, title: 'Reviewed title', remark: appendRemark(source.remark, 'Copied from 001') } },
    { number: '001', base: source, changes: { ...source, remark: appendRemark(source.remark, 'Copied to 002') } }
  ] };
  assert.equal((await f.send(payload)).status, 200);
  const disk = JSON.parse(await readFile(f.path, 'utf8'));
  assert.equal(disk[1].title, 'Reviewed title');
  assert.equal(disk[1].link, source.link);
  assert.equal(disk[0].link, source.link);
  assert.equal(disk[0].title, source.title);
  assert.equal(disk[0].remark, `${source.remark}\nCopied to 002`);
  assert.equal(disk[1].remark, `${source.remark}\nCopied from 001`);
});

test('a concurrent link change prevents a content swap', () => {
  const drawers = inventory();
  const payload = swap(drawers);
  drawers[1].link = 'https://example.com/changed';
  const before = structuredClone(drawers);
  assert.throws(() => applyContentUpdates(drawers, payload), error => error.status === 409);
  assert.deepEqual(drawers, before);
});

test('copy source conflict prevents saving destination or history', () => {
  const drawers = inventory();
  const source = snapshot(drawers[0]);
  const payload = { operation: 'copy', updates: [
    { number: '002', base: snapshot(drawers[1]), changes: { ...source, remark: appendRemark(source.remark, 'Copied from 001') } },
    { number: '001', base: source, changes: { ...source, remark: appendRemark(source.remark, 'Copied to 002') } }
  ] };
  drawers[0].remark = 'Changed elsewhere';
  const before = structuredClone(drawers);
  assert.throws(() => applyContentUpdates(drawers, payload), error => error.status === 409);
  assert.deepEqual(drawers, before);
  assert.throws(() => appendRemark('x'.repeat(20000), 'Copied to 002'), error => error.status === 400);
});
