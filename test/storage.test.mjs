import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { storageTypes, storageFlags } from '../html/storage.js';
import { applyPatch, validateInventory, applyContentUpdates, contentFields, appendRemark } from '../lib/inventory-schema.mjs';
import { createDrawerFilter } from '../html/search.js';

const inventory = JSON.parse(await readFile(new URL('../drawers.json', import.meta.url), 'utf8'));
const snapshot = drawer => Object.fromEntries(contentFields.map(field => [field, structuredClone(drawer[field])]));

test('331 locations have the approved exclusive initial storage ranges and consistent boolean flags', () => {
  assert.equal(validateInventory(structuredClone(inventory)).length, 331);
  for (const drawer of inventory) {
    const n = Number(drawer.number);
    const expected = n <= 210 ? 'mini125' : n < 315 ? 'long250' : 'video_box';
    assert.equal(drawer.storageType, expected);
    assert.deepEqual(Object.fromEntries(storageTypes.map(type => [type.flag, drawer[type.flag]])), storageFlags(expected));
  }
  assert.equal(inventory[330].position, 'L67/1');
});

test('editing storage type synchronizes every boolean and keeps content unchanged', () => {
  for (const type of storageTypes) {
    const drawers = structuredClone(inventory);
    const oldContent = snapshot(drawers[0]);
    applyPatch(drawers, '001', { base: { storageType: drawers[0].storageType }, changes: { storageType: type.value } });
    assert.deepEqual(snapshot(drawers[0]), oldContent);
    assert.deepEqual(Object.fromEntries(storageTypes.map(t => [t.flag, drawers[0][t.flag]])), storageFlags(type.value));
    validateInventory(drawers);
  }
});

test('unknown types, direct flag edits, stale storage types and inconsistent inventory flags are rejected', () => {
  const drawers = structuredClone(inventory);
  assert.throws(() => applyPatch(drawers, '001', { base: { storageType: 'mini125' }, changes: { storageType: 'invalid' } }));
  assert.throws(() => applyPatch(drawers, '001', { base: { is_mini125: true }, changes: { is_mini125: false } }));
  assert.throws(() => applyPatch(drawers, '001', { base: { storageType: 'video_box' }, changes: { storageType: 'closet_drawer' } }), error => error.status === 409);
  drawers[0].is_video_box = true;
  assert.throws(() => validateInventory(drawers));
});

test('content swap between different storage types keeps type and flags at each location', () => {
  const drawers = structuredClone(inventory);
  const first = snapshot(drawers[0]);
  const second = snapshot(drawers[210]);
  applyContentUpdates(drawers, { updates: [
    { number: '001', base: first, changes: { ...second, remark: appendRemark(second.remark, 'Swapped with 211') } },
    { number: '211', base: second, changes: { ...first, remark: appendRemark(first.remark, 'Swapped with 001') } }
  ] });
  assert.equal(drawers[0].storageType, 'mini125');
  assert.equal(drawers[210].storageType, 'long250');
  validateInventory(drawers);
});

test('storage labels are searchable including new video boxes', () => {
  const locations = inventory.map(drawer => ({ ...drawer, title: '', description: '', remark: '', searchTag: [] }));
  assert.equal(locations.filter(createDrawerFilter('video box')).length, 17);
  assert.equal(locations.filter(createDrawerFilter('long drawer')).length, 104);
  assert.equal(locations.filter(createDrawerFilter('mini 125')).length, 210);
});
