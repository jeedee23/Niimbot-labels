import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from 'jose';
import { createWorker } from '../worker.mjs';
import { contentFields, validateInventory, appendRemark } from '../lib/inventory-schema.mjs';

const inventory = validateInventory(JSON.parse(await readFile(new URL('../drawers.json', import.meta.url), 'utf8')));
const keys = await generateKeyPair('RS256');
const jwk = await exportJWK(keys.publicKey);
jwk.kid = 'test-key';
jwk.alg = 'RS256';
const signingKeys = createLocalJWKSet({ keys: [jwk] });
const origin = 'https://niimbot-labels.example';
const env = {
  ACCESS_ISSUER: 'https://test-team.cloudflareaccess.com',
  ACCESS_AUD: 'a'.repeat(64),
  GITHUB_REPOSITORY: 'test-owner/test-repository',
  GITHUB_BRANCH: 'main',
  GITHUB_TOKEN: 'test-only-not-a-real-token'
};

async function token(claims = {}, signingKey = keys.privateKey) {
  return new SignJWT({ email: 'owner@example.com', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(claims.iss || env.ACCESS_ISSUER)
    .setAudience(claims.aud || env.ACCESS_AUD)
    .setSubject('test-user')
    .setIssuedAt()
    .setExpirationTime(claims.exp || '1h')
    .sign(signingKey);
}

const validToken = await token();

function fixture() {
  let remote = structuredClone(inventory);
  let version = 1;
  const sha = () => version.toString(16).padStart(40, '0');
  const calls = [];
  const photos = new Map();
  let beforePut;
  const fetchGitHub = async (url, options) => {
    assert.ok(url.startsWith('https://api.github.com/repos/test-owner/test-repository/contents/'));
    assert.equal(options.headers.Authorization, `Bearer ${env.GITHUB_TOKEN}`);
    assert.equal(options.redirect, 'manual');
    calls.push({ url, options });
    if (new URL(url).pathname.includes('/contents/html/images/')) {
      const path = new URL(url).pathname;
      if (options.method === 'PUT') {
        const payload = JSON.parse(options.body);
        assert.equal(payload.branch, 'main');
        assert.match(payload.message, /Co-authored-by: Copilot/);
        photos.set(path, payload.content);
        return Response.json({ content: { sha: 'f'.repeat(40) } });
      }
      if (options.method === 'DELETE') {
        const payload = JSON.parse(options.body);
        assert.equal(payload.sha, 'f'.repeat(40));
        assert.equal(payload.branch, 'main');
        assert.ok(!remote.some(drawer => `/repos/test-owner/test-repository/contents/html/${drawer.photo}` === path));
        photos.delete(path);
        return Response.json({ commit: { sha: 'e'.repeat(40) } });
      }
      if (!photos.has(path)) return new Response(null, { status: 404 });
      return Response.json({ type: 'file', encoding: 'base64', sha: 'f'.repeat(40), content: photos.get(path) });
    }
    if (options.method === 'PUT') {
      if (beforePut) {
        const action = beforePut;
        beforePut = undefined;
        action(remote);
        version++;
      }

      const payload = JSON.parse(options.body);
      if (payload.sha !== sha()) return Response.json({ message: 'sha conflict' }, { status: 409 });
      assert.equal(payload.branch, 'main');
      assert.match(payload.message, /Co-authored-by: Copilot/);
      remote = JSON.parse(Buffer.from(payload.content, 'base64').toString('utf8'));
      version++;
      return Response.json({ content: { sha: sha() } });
    }
    assert.equal(new URL(url).searchParams.get('ref'), 'main');
    return Response.json({
      type: 'file', encoding: 'base64', sha: sha(),
      content: Buffer.from(JSON.stringify(remote)).toString('base64')
    });
  };
  const worker = createWorker({ fetchGitHub, signingKeys });
  return {
    worker, calls, photos, fetchGitHub,
    remote: () => remote,
    race(action) { beforePut = action; },
    get(assertion = validToken, environment = env) {
      return worker.fetch(new Request(`${origin}/api/drawers`, {
        headers: assertion ? { 'Cf-Access-Jwt-Assertion': assertion } : {}
      }), environment);
    },
    patch(payload, { number = '101', assertion = validToken, requestOrigin = origin, contentType = 'application/json' } = {}) {
      return worker.fetch(new Request(`${origin}/api/drawers/${number}`, {
        method: 'PATCH',
        headers: { 'Cf-Access-Jwt-Assertion': assertion, Origin: requestOrigin, 'Content-Type': contentType },
        body: JSON.stringify(payload)
      }), env);
    }
  };
}

const pngContent = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1kAAAAASUVORK5CYII=';

const contentSnapshot = drawer => Object.fromEntries(contentFields.map(field => [field, structuredClone(drawer[field])]));
const contentSwap = drawers => ({ updates: [
  { number: '001', base: contentSnapshot(drawers[0]), changes: { ...contentSnapshot(drawers[1]), remark: appendRemark(drawers[1].remark, 'Swapped with 002') } },
  { number: '002', base: contentSnapshot(drawers[1]), changes: { ...contentSnapshot(drawers[0]), remark: appendRemark(drawers[0].remark, 'Swapped with 001') } }
] });
function sendContent(f, payload, requestOrigin = origin) {
  return f.worker.fetch(new Request(`${origin}/api/content`, {
    method: 'POST',
    headers: { 'Cf-Access-Jwt-Assertion': validToken, Origin: requestOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }), env);
}

test('hosted legacy inventory accepts and persists a link and rejects stale edits', async () => {
  const f = fixture();
  for (const drawer of f.remote()) delete drawer.link;
  const response = await f.get();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).drawers[100].link, '');
  const link = 'https://example.com/item?a=1&b=2';
  const saved = await f.patch({ base: { link: '' }, changes: { link } });
  assert.equal(saved.status, 200);
  assert.equal(f.remote()[100].link, link);
  assert.equal((await f.patch({ base: { link: '' }, changes: { link: 'stale' } })).status, 409);
});

test('hosted swap saves both drawers in one GitHub inventory commit', async () => {
  const f = fixture();
  f.remote()[0].title = 'First';
  f.remote()[1].title = 'Second';
  f.remote()[0].photo = `images/drawer_001_${'a'.repeat(32)}.png`;
  const payload = contentSwap(f.remote());
  const response = await sendContent(f, payload);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).drawers.length, 2);
  assert.deepEqual(contentSnapshot(f.remote()[0]), payload.updates[0].changes);
  assert.deepEqual(contentSnapshot(f.remote()[1]), payload.updates[1].changes);
  assert.equal(validateInventory(f.remote()).length, 331);
  assert.equal(f.calls.filter(call => call.options.method === 'PUT').length, 1);
});

test('hosted swap retries unrelated SHA race without losing other drawer edits', async () => {
  const f = fixture();
  const payload = contentSwap(f.remote());
  f.race(remote => { remote[2].title = 'Other user edit'; });
  assert.equal((await sendContent(f, payload)).status, 200);
  assert.equal(f.remote()[2].title, 'Other user edit');
  assert.deepEqual(contentSnapshot(f.remote()[0]), payload.updates[0].changes);
});

test('hosted swap conflict preserves both drawers and reports no partial replacement', async () => {
  const f = fixture();
  const payload = contentSwap(f.remote());
  f.race(remote => { remote[1].remark = 'Concurrent destination edit'; });
  const before = contentSnapshot(f.remote()[0]);
  assert.equal((await sendContent(f, payload)).status, 409);
  assert.deepEqual(contentSnapshot(f.remote()[0]), before);
  assert.equal(f.remote()[1].remark, 'Concurrent destination edit');
});

test('hosted paste saves retained copied photo bytes to a new destination image', async () => {
  const f = fixture();
  const content = contentSnapshot(f.remote()[0]);
  content.photo = `images/drawer_001_${'a'.repeat(32)}.png`;
  const response = await sendContent(f, {
    updates: [{ number: '002', base: contentSnapshot(f.remote()[1]), changes: content }],
    image: { type: 'image/png', content: pngContent }
  });
  assert.equal(response.status, 200);
  const saved = (await response.json()).drawers[0];
  assert.match(saved.photo, /^images\/drawer_002_/);
  assert.equal(saved.title, content.title);
  assert.equal(f.photos.get(`/repos/test-owner/test-repository/contents/html/${saved.photo}`), pngContent);
});

test('hosted content endpoint rejects cross-origin edits before writing', async () => {
  const f = fixture();
  assert.equal((await sendContent(f, contentSwap(f.remote()), 'https://other.example')).status, 403);
  assert.equal(f.calls.length, 0);
});

test('hosted storage edit preserves content and persists synchronized type flags', async () => {
  const f = fixture();
  const before = contentSnapshot(f.remote()[330]);
  const response = await f.patch({ base: { storageType: 'video_box' }, changes: { storageType: 'closed_plank' } }, { number: '331' });
  assert.equal(response.status, 200);
  assert.equal(f.remote()[330].is_closed_plank, true);
  assert.equal(f.remote()[330].is_video_box, false);
  assert.deepEqual(contentSnapshot(f.remote()[330]), before);
  validateInventory(f.remote());
});

test('hosted reviewed copy saves source history and destination photo in one inventory commit', async () => {
  const f = fixture();
  const source = contentSnapshot(f.remote()[0]);
  const copied = { ...source, photo: `images/drawer_001_${'a'.repeat(32)}.png` };
  const response = await sendContent(f, {
    operation: 'copy',
    updates: [
      { number: '002', base: contentSnapshot(f.remote()[1]), changes: { ...copied, title: 'Reviewed', remark: appendRemark(copied.remark, 'Copied from 001') } },
      { number: '001', base: source, changes: { ...source, remark: appendRemark(source.remark, 'Copied to 002') } }
    ],
    image: { type: 'image/png', content: pngContent }
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).drawers.length, 2);
  assert.equal(f.remote()[0].photo, source.photo);
  assert.equal(f.remote()[0].remark, appendRemark(source.remark, 'Copied to 002'));
  assert.equal(f.remote()[1].remark, appendRemark(copied.remark, 'Copied from 001'));
  assert.equal(f.remote()[1].title, 'Reviewed');
  assert.match(f.remote()[1].photo, /^images\/drawer_002_/);
  assert.equal(f.calls.filter(call => call.options.method === 'PUT' && !call.url.includes('/html/')).length, 1);
});

test('hosted grouped image remains until its last drawer is replaced', async () => {
  const f = fixture();
  const old = 'images/MVIMG_20000101_010101.jpg';
  f.remote()[0].photo = old;
  f.remote()[1].photo = old;
  const path = `/repos/test-owner/test-repository/contents/html/${old}`;
  f.photos.set(path, pngContent);
  for (const number of ['001', '002']) {
    const response = await f.worker.fetch(new Request(`${origin}/api/drawers/${number}/photo`, {
      method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': validToken, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ basePhoto: old, type: 'image/png', content: pngContent })
    }), env);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).warning, undefined);
    assert.equal(f.photos.has(path), number === '001');
  }
  assert.equal(f.calls.filter(call => call.options.method === 'DELETE').length, 1);
});

test('hosted cleanup failure reports a warning without losing the saved photo', async () => {
  const f = fixture();
  const old = 'images/MVIMG_20000101_010101.jpg';
  f.remote()[0].photo = old;
  const worker = createWorker({
    signingKeys,
    fetchGitHub: async (url, options) => {
      if (new URL(url).pathname.endsWith('/html/' + old)) return new Response(null, { status: 500 });
      return f.fetchGitHub(url, options);
    }
  });
  const response = await worker.fetch(new Request(`${origin}/api/drawers/001/photo`, {
    method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': validToken, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ basePhoto: old, type: 'image/png', content: pngContent })
  }), env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.match(result.warning, /new image is saved/);
  assert.equal(f.remote()[0].photo, result.drawer.photo);
});

test('hosted drawer photo uploads change only that drawer and serve immediately without a deployment', async () => {
  const f = fixture();
  const before = structuredClone(f.remote());
  const response = await f.worker.fetch(new Request(`${origin}/api/drawers/101/photo`, {
    method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': validToken, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ basePhoto: before[100].photo, type: 'image/png', content: pngContent })
  }), env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.match(result.drawer.photo, /^images\/drawer_101_[a-f0-9]{32}\.png$/);
  for (let index = 0; index < before.length; index++) {
    if (index !== 100) assert.deepEqual(f.remote()[index], before[index]);
  }
  assert.equal(f.remote()[100].title, before[100].title);
  const imageResponse = await f.worker.fetch(new Request(`${origin}/api/photos/${result.drawer.photo.slice(7)}`, {
    headers: { 'Cf-Access-Jwt-Assertion': validToken }
  }), env);
  assert.equal(imageResponse.status, 200);
  assert.equal(imageResponse.headers.get('Content-Type'), 'image/png');
  assert.equal(Buffer.from(await imageResponse.arrayBuffer()).toString('base64'), pngContent);
});

test('hosted image upload rejects foreign origins, malformed images, stale base and unauthenticated requests', async () => {
  for (const variant of [
    { origin: 'https://foreign.example', status: 403 },
    { assertion: '', status: 401 },
    { content: 'PHNjcmlwdD4=', status: 400 },
    { basePhoto: null, status: 409 }
  ]) {
    const f = fixture();
    const response = await f.worker.fetch(new Request(`${origin}/api/drawers/101/photo`, {
      method: 'POST', headers: {
        'Cf-Access-Jwt-Assertion': variant.assertion ?? validToken, Origin: variant.origin || origin, 'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        basePhoto: Object.hasOwn(variant, 'basePhoto') ? variant.basePhoto : f.remote()[100].photo,
        type: 'image/png', content: variant.content || pngContent
      })
    }), env);
    assert.equal(response.status, variant.status);
    assert.equal(f.calls.filter(call => call.options.method === 'PUT').length, 0);
  }
});

test('verified Access login reads current GitHub data instead of a deployed snapshot', async () => {
  const f = fixture();
  f.remote()[100].title = 'Latest repository title';
  const response = await f.get();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const result = await response.json();
  assert.equal(result.readOnly, false);
  assert.equal(result.drawers.length, 331);
  assert.equal(result.drawers[100].title, 'Latest repository title');
  assert.match(result.revision, /^[a-f0-9]{40}$/);
});

test('missing, malformed, expired and wrong-audience logins never reach GitHub', async () => {
  const otherKeys = await generateKeyPair('RS256');
  const f = fixture();
  for (const assertion of [
    null, 'forged', await token({ exp: Math.floor(Date.now() / 1000) - 60 }),
    await token({ aud: 'b'.repeat(64) }),
    await token({ iss: 'https://other-team.cloudflareaccess.com' }),
    await token({}, otherKeys.privateKey)
  ]) {
    const response = await f.get(assertion);
    assert.equal(response.status, 401);
    assert.ok((await response.json()).error);
  }
  assert.equal(f.calls.length, 0);
});

test('a signed token without user email is rejected', async () => {
  const f = fixture();
  assert.equal((await f.get(await token({ email: null }))).status, 403);
  assert.equal(f.calls.length, 0);
});

test('missing Access configuration or GitHub secret fails closed', async () => {
  const f = fixture();
  for (const config of [
    { ...env, ACCESS_AUD: '' }, { ...env, ACCESS_ISSUER: 'https://evil.example' },
    { ...env, GITHUB_TOKEN: '' }, { ...env, GITHUB_REPOSITORY: '' }
  ]) {
    const response = await f.get(validToken, config);
    assert.equal(response.status, 503);
    assert.ok((await response.json()).error);
  }
  assert.equal(f.calls.length, 0);
});

test('successful save commits exact spaces, Unicode, newlines and tag entries', async () => {
  const f = fixture();
  const old = structuredClone(f.remote()[100]);
  const changes = {
    title: '  M3  afstand \u00e9 \u{1f527}  ',
    description: 'first line \n second line  ',
    remark: 'remark  ',
    searchTag: [' M3 ', '', 'afstand  ']
  };
  const base = Object.fromEntries(Object.keys(changes).map(key => [key, old[key]]));
  const response = await f.patch({ base, changes });
  assert.equal(response.status, 200);
  const result = await response.json();
  for (const key of Object.keys(changes)) {
    assert.deepEqual(result.drawer[key], changes[key]);
    assert.deepEqual(f.remote()[100][key], changes[key]);
  }
  for (const key of ['number', 'position', 'photo', 'sourceLabel']) assert.equal(f.remote()[100][key], old[key]);
  assert.match(result.revision, /^[a-f0-9]{40}$/);
  assert.equal(f.calls.filter(call => call.options.method === 'PUT').length, 1);
});

test('same-field changes conflict before a GitHub write', async () => {
  const f = fixture();
  const old = f.remote()[100].title;
  f.remote()[100].title = 'Other writer';
  const response = await f.patch({ base: { title: old }, changes: { title: 'My draft' } });
  assert.equal(response.status, 409);
  assert.equal(f.remote()[100].title, 'Other writer');
  assert.equal(f.calls.filter(call => call.options.method === 'PUT').length, 0);
});

test('a GitHub SHA race retries safely and retains unrelated edits', async () => {
  const f = fixture();
  const old = f.remote()[100].title;
  f.race(remote => {
    remote[100].remark = 'Another client remark';
    remote[101].description = 'Another drawer edited';
  });
  const response = await f.patch({ base: { title: old }, changes: { title: 'My new title' } });
  assert.equal(response.status, 200);
  assert.equal(f.remote()[100].title, 'My new title');
  assert.equal(f.remote()[100].remark, 'Another client remark');
  assert.equal(f.remote()[101].description, 'Another drawer edited');
  assert.equal(f.calls.filter(call => call.options.method === 'PUT').length, 2);
});

test('a SHA race on the edited field stops rather than overwrite the other writer', async () => {
  const f = fixture();
  const old = f.remote()[100].title;
  f.race(remote => { remote[100].title = 'Winner'; });
  const response = await f.patch({ base: { title: old }, changes: { title: 'Loser' } });
  assert.equal(response.status, 409);
  assert.equal(f.remote()[100].title, 'Winner');
  assert.equal(f.calls.filter(call => call.options.method === 'PUT').length, 1);
});

test('different fields and drawers can save concurrently with SHA conflict retries', async () => {
  const f = fixture();
  const old = structuredClone(f.remote());
  const responses = await Promise.all([
    f.patch({ base: { title: old[100].title }, changes: { title: 'Concurrent title' } }),
    f.patch({ base: { remark: old[100].remark }, changes: { remark: 'Concurrent remark' } }),
    f.patch({ base: { description: old[101].description }, changes: { description: 'Other drawer' } }, { number: '102' })
  ]);
  assert.deepEqual(responses.map(response => response.status), [200, 200, 200]);
  assert.equal(f.remote()[100].title, 'Concurrent title');
  assert.equal(f.remote()[100].remark, 'Concurrent remark');
  assert.equal(f.remote()[101].description, 'Other drawer');
});

test('cross-origin, wrong media type and invalid field edits are rejected before reading GitHub', async () => {
  const f = fixture();
  const payload = { base: { title: inventory[100].title }, changes: { title: 'Draft' } };
  assert.equal((await f.patch(payload, { requestOrigin: 'https://evil.example' })).status, 403);
  assert.equal((await f.patch(payload, { requestOrigin: '' })).status, 403);
  assert.equal((await f.patch(payload, { contentType: 'text/plain' })).status, 415);
  for (const bad of [
    { base: {}, changes: { title: 'missing base' } },
    { base: { number: '101' }, changes: { number: '001' } },
    { base: { searchTag: [] }, changes: { searchTag: 'not array' } }
  ]) assert.equal((await f.patch(bad)).status, 400);
  assert.equal(f.calls.length, 0);
});

test('malformed and oversized JSON bodies produce explicit errors without writes', async () => {
  const f = fixture();
  for (const [body, status] of [['{', 400], ['x'.repeat(530000), 413]]) {
    const response = await f.worker.fetch(new Request(`${origin}/api/drawers/101`, {
      method: 'PATCH',
      headers: { 'Cf-Access-Jwt-Assertion': validToken, Origin: origin, 'Content-Type': 'application/json' },
      body
    }), env);
    assert.equal(response.status, status);
    assert.ok((await response.json()).error);
  }
  assert.equal(f.calls.length, 0);
});

test('GitHub read failures are explicit and never return a success-shaped snapshot', async () => {
  for (const status of [401, 403, 404, 429, 500]) {
    const worker = createWorker({
      signingKeys,
      fetchGitHub: async () => Response.json({ message: 'do not expose upstream body' }, { status })
    });
    const response = await worker.fetch(new Request(`${origin}/api/drawers`, {
      headers: { 'Cf-Access-Jwt-Assertion': validToken }
    }), env);
    assert.equal(response.status, 502);
    const result = await response.json();
    assert.ok(result.error);
    assert.equal(result.drawers, undefined);
    assert.ok(!JSON.stringify(result).includes('do not expose upstream body'));
    assert.ok(!JSON.stringify(result).includes(env.GITHUB_TOKEN));
  }
});

test('default fetch uses Cloudflare-supported manual redirects', async () => {
  const originalFetch = globalThis.fetch;
  let worker;
  let calls = 0;
  try {
    globalThis.fetch = async (url, options) => {
      calls++;
      // Workers supports only follow/manual; error mode throws before any HTTP response.
      if (options.redirect !== 'manual') throw new TypeError('Invalid redirect value.');
      return Response.json({
        type: 'file', encoding: 'base64', sha: 'a'.repeat(40),
        content: Buffer.from(JSON.stringify(inventory)).toString('base64')
      });
    };
    worker = createWorker({ signingKeys });
  } finally {
    globalThis.fetch = originalFetch;
  }
  const response = await worker.fetch(new Request(`${origin}/api/drawers`, {
    headers: { 'Cf-Access-Jwt-Assertion': validToken }
  }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).drawers.length, 331);
  assert.equal(calls, 1);
});

test('GitHub redirects are rejected without forwarding credentials to the target', async () => {
  let calls = 0;
  const worker = createWorker({
    signingKeys,
    fetchGitHub: async (url, options) => {
      calls++;
      assert.equal(new URL(url).hostname, 'api.github.com');
      assert.equal(options.redirect, 'manual');
      return new Response(null, { status: 302, headers: { Location: 'https://other.example' } });
    }
  });
  const response = await worker.fetch(new Request(`${origin}/api/drawers`, {
    headers: { 'Cf-Access-Jwt-Assertion': validToken }
  }), env);
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /HTTP 302/);
  assert.equal(calls, 1);
});

test('network failure during loading does not incorrectly imply that a save was attempted', async () => {
  const worker = createWorker({
    signingKeys,
    fetchGitHub: async () => { throw new TypeError('Network unavailable'); }
  });
  const response = await worker.fetch(new Request(`${origin}/api/drawers`, {
    headers: { 'Cf-Access-Jwt-Assertion': validToken }
  }), env);
  assert.equal(response.status, 502);
  const result = await response.json();
  assert.match(result.error, /No save was attempted/);
  assert.doesNotMatch(result.error, /save may have completed/);
});

test('invalid GitHub inventory is not overwritten', async () => {
  let writes = 0;
  const worker = createWorker({
    signingKeys,
    fetchGitHub: async (url, options) => {
      if (options.method === 'PUT') writes++;
      return Response.json({ type: 'file', encoding: 'base64', sha: 'a'.repeat(40), content: btoa('[]') });
    }
  });
  const response = await worker.fetch(new Request(`${origin}/api/drawers/101`, {
    method: 'PATCH',
    headers: { 'Cf-Access-Jwt-Assertion': validToken, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ base: { title: inventory[100].title }, changes: { title: 'Draft' } })
  }), env);
  assert.equal(response.status, 502);
  assert.equal(writes, 0);
});

test('repeated GitHub SHA conflicts stop after three bounded attempts', async () => {
  let writes = 0;
  const worker = createWorker({
    signingKeys,
    fetchGitHub: async (url, options) => {
      if (options.method === 'PUT') {
        writes++;
        return Response.json({ message: 'race' }, { status: 409 });
      }
      return Response.json({ type: 'file', encoding: 'base64', sha: 'a'.repeat(40), content: Buffer.from(JSON.stringify(inventory)).toString('base64') });
    }
  });
  const response = await worker.fetch(new Request(`${origin}/api/drawers/101`, {
    method: 'PATCH',
    headers: { 'Cf-Access-Jwt-Assertion': validToken, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ base: { title: inventory[100].title }, changes: { title: 'Draft' } })
  }), env);
  assert.equal(response.status, 409);
  assert.equal(writes, 3);
});

test('unknown API routes return an explicit error after authentication', async () => {
  const f = fixture();
  const response = await f.worker.fetch(new Request(`${origin}/api/unknown`, {
    headers: { 'Cf-Access-Jwt-Assertion': validToken }
  }), env);
  assert.equal(response.status, 404);
  assert.ok((await response.json()).error);
  assert.equal(f.calls.length, 0);
});

test('static requests use the asset binding without exposing a GitHub credential', async () => {
  const request = new Request(`${origin}/images/MVIMG_20261028_141136.jpg`);
  const expected = new Response('photo');
  const worker = createWorker();
  const result = await worker.fetch(request, {
    ...env, ASSETS: { fetch: async forwarded => {
      assert.equal(forwarded, request);
      assert.equal(forwarded.headers.get('Authorization'), null);
      return expected;
    } }
  });
  assert.equal(result, expected);
});
