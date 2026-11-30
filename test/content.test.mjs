import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, mkdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server.mjs';
import { contentFields, applyContentUpdates, validateInventory, validateContentUpdates } from '../lib/inventory-schema.mjs';

const inventory = () => Array.from({ length: 210 }, (_, index) => ({
  number: String(index + 1).padStart(3, '0'),
  position: `L${Math.floor(index / 5) + 1}/${index % 5 + 1}`,
  title: `Title ${index}`, description: ` Description ${index}\n `,
  searchTag: [` tag ${index} `], remark: `Remark ${index}`, photo: null, sourceLabel: `Original ${index}`
}));
const snapshot = drawer => Object.fromEntries(contentFields.map(field => [field, structuredClone(drawer[field])]));
const swap = drawers => ({ updates: [
  { number: '001', base: snapshot(drawers[0]), changes: snapshot(drawers[1]) },
  { number: '002', base: snapshot(drawers[1]), changes: snapshot(drawers[0]) }
] });
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1kAAAAASUVORK5CYII=';

test('swap exchanges all content including uploaded photos without moving drawer identity', () => {
  const drawers = inventory();
  drawers[0].photo = `images/drawer_001_${'a'.repeat(32)}.png`;
  const before = structuredClone(drawers);
  applyContentUpdates(drawers, swap(drawers));
  assert.deepEqual(snapshot(drawers[0]), snapshot(before[1]));
  assert.deepEqual(snapshot(drawers[1]), snapshot(before[0]));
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
  assert.deepEqual(snapshot(disk[0]), snapshot(f.drawers[1]));
  assert.deepEqual(snapshot(disk[1]), snapshot(f.drawers[0]));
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
  assert.equal(validateInventory(JSON.parse(await readFile(f.path, 'utf8'))).length, 210);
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
