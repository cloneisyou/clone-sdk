import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { test } from 'node:test';
import { createServer as createViteServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const close = server => new Promise(resolve => server.close(resolve));

test('a stale grant blocks new predictions until the demo user disconnects and reviews a new connection', async () => {
  let state;
  let grants = 0;
  let invalidExchange = true;
  const revokeReplies = [{}, { status: 'pending' }, { status: 'revoked' }];
  const revokeErrors = [[403, 'connection_revoked'], [404, 'unknown_resource'], [404, 'connection_not_found']];
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const calls = [];
  const upstream = createHttpServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    calls.push({ path: req.url, body });
    const reply = (status, result) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    };
    if (req.url === '/v1/connections') {
      state = body.state;
      return reply(200, { request_id: 'flow', authorize_url: 'https://example.com/approve' });
    }
    if (req.url === '/v1/connections/exchange') {
      if (invalidExchange) { invalidExchange = false; return reply(200, {}); }
      if (!grants) { entered.resolve(); await release.promise; }
      grants++;
      return reply(200, { connection_id: 'grant-' + grants, status: 'connected', profile_revision: 'rev', grant_revision: grants });
    }
    if (req.url === '/v1/connections/grant-1/revoke') return reply(200, revokeReplies.shift());
    if (req.url === '/v1/connections/grant-2/revoke') {
      const [status, code] = revokeErrors.shift();
      return reply(status, { detail: { code } });
    }
    if (req.url === '/v1/predictions') return reply(409, { detail: { code: 'context_changed_reconnect' } });
    return reply(404, {});
  });
  await listen(upstream);
  const reservation = createHttpServer(); await listen(reservation);
  const port = reservation.address().port; await close(reservation);
  Object.assign(process.env, { CLONE_SDK_DEMO_PORT: String(port), CLONE_DEMO_BACKEND: '1',
    CLONE_API_URL: `http://127.0.0.1:${upstream.address().port}`, CLONE_APP_KEY: 'clnp_fixture' });
  let proxy;
  try {
    proxy = await createViteServer({ configFile: fileURLToPath(new URL('../../examples/react/vite.config.ts', import.meta.url)) });
    await proxy.listen();
    const origin = `http://127.0.0.1:${port}`;
    const post = (path, body) => fetch(origin + '/api/clone/' + path, { method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    async function start() {
      assert.equal((await post('connect', {})).status, 200);
      return origin + '/callback?request_id=flow&code=synthetic&state=' + state;
    }
    const finish = async callback => (await fetch(callback, { redirect: 'manual' })).status;
    const saved = async () => (await fetch(origin + '/api/clone/state')).json();
    assert.equal(await finish(await start()), 502);
    assert.equal((await saved()).connection_id, null);
    const old = await start();
    const current = await start();
    assert.equal(await finish(old), 400);
    const pending = finish(current);
    await Promise.race([entered.promise, pending.then(status => assert.fail('Exchange ended early with ' + status))]);
    assert.equal((await post('connect', {})).status, 409);
    assert.equal(await finish(old), 409);
    release.resolve();
    assert.equal(await pending, 303);
    assert.equal(await finish(current), 400);
    assert.equal((await saved()).connection_id, 'grant-1');
    const request = { request_id: 'first', session_id: 'thread', context_revision: '1',
      mode: 'complete_draft', draft: { text: 'a', revision: 1 }, user_id: 'forged' };
    assert.equal((await post('predict', request)).status, 403);
    const bound = { ...request, connection_id: 'grant-1' };
    assert.equal((await post('predict', bound)).status, 409);
    assert.equal((await (await fetch(origin + '/api/clone/state')).json()).reconnect_required, true);
    assert.equal((await post('predict', { ...bound, request_id: 'second' })).status, 409);
    assert.equal((await post('connect', {})).status, 409);
    assert.equal((await post('disconnect', { connection_id: 'different' })).status, 403);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal((await post('disconnect', { connection_id: 'grant-1' })).status, 502);
      const retained = await saved();
      assert.equal(retained.connection_id, 'grant-1');
      assert.equal(retained.reconnect_required, true);
      assert.equal((await post('connect', {})).status, 409);
    }
    const revoked = await post('disconnect', { connection_id: 'grant-1' });
    assert.equal(revoked.status, 200);
    assert.deepEqual(await revoked.json(), { status: 'revoked' });
    assert.equal(await finish(await start()), 303);
    const next = await saved();
    assert.equal(next.connection_id, 'grant-2');
    assert.equal(next.reconnect_required, false);
    assert.equal((await post('predict', bound)).status, 403);
    assert.deepEqual(calls.map(call => call.path), ['/v1/connections', '/v1/connections/exchange',
      '/v1/connections', '/v1/connections', '/v1/connections/exchange', '/v1/predictions',
      '/v1/connections/grant-1/revoke', '/v1/connections/grant-1/revoke',
      '/v1/connections/grant-1/revoke', '/v1/connections', '/v1/connections/exchange']);
    for (const status of [403, 404]) {
      const failure = await post('disconnect', { connection_id: 'grant-2' });
      assert.equal(failure.status, status);
      assert.equal((await failure.json()).local_binding_removed, undefined);
      const retained = await saved();
      assert.equal(retained.connection_id, 'grant-2');
      assert.equal(retained.reconnect_required, true);
      assert.equal((await post('connect', {})).status, 409);
    }
    const missing = await post('disconnect', { connection_id: 'grant-2' });
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { detail: { code: 'connection_not_found' }, local_binding_removed: true });
    assert.equal((await saved()).connection_id, null);
    assert.equal(await finish(await start()), 303);
    assert.equal((await saved()).connection_id, 'grant-3');
    assert.ok(calls.every(call => call.body.user_id === 'demo-customer-user'));
  } finally {
    release.resolve();
    await proxy?.close(); await close(upstream);
  }
});

test('feedback clearing accepts an empty browser POST and keeps subject and origin server-owned', async () => {
  const calls = [];
  const upstream = createHttpServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push({ path: req.url, body: JSON.parse(body) });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(calls.length === 1 ? { status: 'pending' } : { status: 'cleared', deleted: 2 }));
  });
  await listen(upstream);
  const reservation = createHttpServer();
  await listen(reservation);
  const port = reservation.address().port;
  await close(reservation);
  Object.assign(process.env, {
    CLONE_SDK_DEMO_PORT: String(port), CLONE_DEMO_BACKEND: '1',
    CLONE_API_URL: `http://127.0.0.1:${upstream.address().port}`, CLONE_APP_KEY: 'clnp_fixture',
  });
  let proxy;
  try {
    proxy = await createViteServer({ configFile: fileURLToPath(new URL('../../examples/react/vite.config.ts', import.meta.url)) });
    await proxy.listen();
    const origin = `http://127.0.0.1:${port}`;
    const denied = await fetch(origin + '/api/clone/clear-feedback', { method: 'POST', headers: { Origin: 'https://other.example' } });
    assert.equal(denied.status, 403);
    assert.equal(calls.length, 0);
    const failed = await fetch(origin + '/api/clone/clear-feedback', { method: 'POST', headers: { Origin: origin } });
    assert.equal(failed.status, 502);
    assert.deepEqual(await failed.json(), { detail: { code: 'invalid_response' } });
    const result = await fetch(origin + '/api/clone/clear-feedback', { method: 'POST', headers: { Origin: origin } });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { status: 'cleared', deleted: 2 });
    assert.deepEqual(calls, Array(2).fill({ path: '/v1/prediction-feedback/clear', body: { user_id: 'demo-customer-user' } }));
  } finally {
    await proxy?.close();
    await close(upstream);
  }
});

test('late fault metrics and event acknowledgments keep their admitted source after recovery', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'clone-pilot-source-'));
  const observations = join(folder, 'observations.ndjson');
  const upstream = createHttpServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(req.url === '/v1/predictions' ? {
      request_id: body.request_id, prediction_id: 'p-' + body.request_id,
      connection_id: null, session_id: body.session_id, draft_revision: body.draft.revision,
      context_revision: body.context_revision, profile_revision: '', grant_revision: 0,
      status: 'suggested', completion: ' suggestion', expires_at: Math.floor(Date.now() / 1000) + 60,
      context_truncated: false, usage: { prediction_units: 1 },
    } : { status: 'recorded' }));
  });
  await listen(upstream);
  const reservation = createHttpServer(); await listen(reservation);
  const port = reservation.address().port; await close(reservation);
  Object.assign(process.env, { CLONE_SDK_DEMO_PORT: String(port), CLONE_DEMO_BACKEND: '1',
    CLONE_DEMO_FAULTS: '1', CLONE_DEMO_PROVIDER_MODE: 'fixture', CLONE_SDK_METRICS_FILE: observations,
    CLONE_API_URL: `http://127.0.0.1:${upstream.address().port}`, CLONE_APP_KEY: 'clnp_fixture' });
  let proxy;
  const rows = async () => JSON.parse('[' + (await readFile(observations, 'utf8')).trim().split('\n').join(',') + ']');
  async function recorded(count) {
    for (let attempt = 0; attempt < 100; attempt++) {
      try { const data = await rows(); if (data.length >= count) return data; } catch {}
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('Expected observation was not recorded');
  }
  try {
    proxy = await createViteServer({ configFile: fileURLToPath(new URL('../../examples/react/vite.config.ts', import.meta.url)) });
    await proxy.listen();
    const origin = `http://127.0.0.1:${port}`;
    const post = (path, body) => fetch(origin + path, { method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const request = { request_id: 'delayed-fault', session_id: 'fixture-session', mode: 'complete_draft',
      draft: { text: 'draft', revision: 1 }, context_revision: 'v1', messages: [] };
    await post('/api/clone/test-fault', { fault: 'latency' });
    const delayed = post('/api/clone/predict', request);
    await recorded(1);
    await post('/api/clone/test-fault', { fault: 'none' });
    assert.equal((await delayed).status, 200);
    await post('/api/clone/metrics', { kind: 'metric', request_id: request.request_id,
      source: 'live', outcome: 'suggested', duration_ms: 5000 });
    await post('/api/clone/events', { event_id: 'accepted-delay', request_id: request.request_id, kind: 'accepted' });
    await post('/api/clone/metrics', { event_id: 'accepted-delay', request_id: request.request_id,
      kind: 'accepted', source: 'live', delivery: 'recorded' });
    const faultRows = await recorded(4);
    assert.equal(faultRows.length, 4);
    assert.ok(faultRows.every(row => row.source === 'fault'));
    await post('/api/clone/metrics', { request_id: 'unknown', kind: 'metric', source: 'live' });
    const normal = await post('/api/clone/predict', { ...request, request_id: 'normal-fixture' });
    assert.equal(normal.status, 200);
    await post('/api/clone/metrics', { kind: 'metric', request_id: 'normal-fixture', source: 'live', outcome: 'suggested' });
    const final = await recorded(6);
    assert.deepEqual(final.map(row => row.source), ['fault', 'fault', 'fault', 'fault', 'fixture', 'fixture']);
  } finally {
    await proxy?.close(); await close(upstream);
    delete process.env.CLONE_SDK_METRICS_FILE;
    delete process.env.CLONE_DEMO_FAULTS;
  }
});
