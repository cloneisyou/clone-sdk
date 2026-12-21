import { describe, expect, it, vi } from 'vitest';
import { CloneClient } from '../src/server.js';
import type { ConnectionFlow } from '../src/server.js';
import type { CompletionRequest, PredictionEvent } from '../src/types.js';

const request: CompletionRequest = {
  session_id: 'thread', context_revision: '1', request_id: 'request',
  mode: 'complete_draft', draft: { text: 'draft', revision: 1 },
};
const flow: ConnectionFlow = {
  requestId: 'request', userId: 'owner', state: 'state', codeVerifier: 'verifier',
  redirectUri: 'https://example.com/callback',
};

function setup() {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({ status: 'recorded' }));
  const client = new CloneClient({ apiKey: 'clnp_fixture', baseUrl: 'https://api.example.com/', fetch });
  return { client, fetch };
}

describe('server client trust boundary', () => {
  it.each([
    'http://api.example.com', 'https://user:password@example.com', 'https://example.com?token=fixture',
    'https://example.com#fragment', 'file:///tmp/service',
  ])('rejects unsafe API base %s before network I/O', baseUrl => {
    const fetch = vi.fn();
    expect(() => new CloneClient({ apiKey: 'clnp_fixture', baseUrl, fetch })).toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects browser construction and non-app credentials', () => {
    expect(() => new CloneClient({ apiKey: 'fixture', baseUrl: 'https://example.com' })).toThrow('app-scoped');
    vi.stubGlobal('window', {});
    try { expect(() => setup()).toThrow('server'); }
    finally { vi.unstubAllGlobals(); }
  });

  it('binds prediction and event identity to the authenticated server user', async () => {
    const { client, fetch } = setup();
    const signal = new AbortController().signal;
    await client.predict('owner', { ...request, user_id: 'forged' } as CompletionRequest, { signal });
    await client.recordEvent('owner', { event_id: 'event', request_id: 'request', kind: 'accepted', user_id: 'forged' } as PredictionEvent);
    fetch.mockResolvedValueOnce(Response.json({ status: 'cleared', deleted: 0 }));
    await client.clearFeedback('owner');
    for (const [, init] of fetch.mock.calls) {
      expect(JSON.parse(init!.body as string).user_id).toBe('owner');
      expect(init!.headers).toMatchObject({ Authorization: 'Bearer clnp_fixture' });
    }
    expect(fetch.mock.calls[0]![1]!.signal?.aborted).toBe(false);
  });

  it('encodes identifiers and preserves nullable usage limits', async () => {
    const { client, fetch } = setup();
    await client.cancel('owner', 'id/with?query');
    fetch.mockResolvedValueOnce(Response.json({ status: 'revoked' }));
    await client.revoke('owner', 'id/with?query');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://api.example.com/v1/predictions/id%2Fwith%3Fquery/cancel',
      'https://api.example.com/v1/connections/id%2Fwith%3Fquery/revoke',
    ]);
    fetch.mockResolvedValueOnce(Response.json({ monthly_cap_cents: null, billing_model: 'payg' }));
    expect(await client.usage()).toMatchObject({ monthly_cap_cents: null });
    expect(fetch.mock.calls.at(-1)![1]!.method).toBe('GET');
    expect(fetch.mock.calls.at(-1)![1]!.body).toBeUndefined();
  });

  it.each([{}, { status: 'pending' }])('requires explicit acknowledgements for HTTP 200 %o', async result => {
    const { client, fetch } = setup();
    fetch.mockImplementation(async () => Response.json(result));
    const invalid = { status: 502, code: 'invalid_response' };
    await expect(client.revoke('owner', 'grant-a')).rejects.toMatchObject(invalid);
    await expect(client.clearFeedback('owner')).rejects.toMatchObject(invalid);
    await expect(client.recordEvent('owner', { event_id: 'event', request_id: 'request', kind: 'accepted' }))
      .rejects.toMatchObject(invalid);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([undefined, -1, 0.5, '1'])('rejects an invalid clear count %o', async deleted => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(Response.json({ status: 'cleared', deleted }));
    await expect(client.clearFeedback('owner')).rejects.toMatchObject({ status: 502, code: 'invalid_response' });
  });

  it.each([
    ['state=forged&request_id=request&code=code', 'owner'],
    ['state=state&request_id=forged&code=code', 'owner'],
    ['state=state&request_id=request', 'owner'],
    ['state=state&request_id=request&code=code', 'other-user'],
  ])('rejects mismatched callback before network I/O', (callback, user) => {
    const { client, fetch } = setup();
    expect(() => client.exchange(flow, new URLSearchParams(callback), user)).toThrow('invalid_connect_callback');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('creates unpredictable PKCE state, hashes the verifier, and exchanges the bound flow', async () => {
    const { client, fetch } = setup();
    fetch.mockImplementation(async () => Response.json({ request_id: 'request', authorize_url: 'https://example.com/authorize' }));
    const first = await client.connect('owner', flow.redirectUri);
    const second = await client.connect('owner', flow.redirectUri);
    expect(first.flow.state).not.toBe(second.flow.state);
    expect(first.flow.codeVerifier).not.toBe(second.flow.codeVerifier);
    expect(first.flow.codeVerifier).toMatch(/^[A-Za-z0-9_-]{64}$/);
    const payload = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(first.flow.codeVerifier));
    expect(payload.code_challenge).toBe(Buffer.from(hash).toString('base64url'));
    expect(payload).not.toHaveProperty('code_verifier');
    fetch.mockResolvedValueOnce(Response.json({ status: 'connected', connection_id: 'grant',
      grant_revision: 1, profile_revision: 'rev' }));
    await client.exchange(first.flow, new URLSearchParams({ state: first.flow.state, request_id: 'request', code: 'code' }), 'owner');
    expect(JSON.parse(fetch.mock.calls.at(-1)![1]!.body as string)).toEqual({
      request_id: 'request', user_id: 'owner', redirect_uri: flow.redirectUri,
      code_verifier: first.flow.codeVerifier, code: 'code',
    });
  });
});

describe('authenticated session predictions', () => {
  const connection = { connection_id: 'grant-a', grant_revision: 2, profile_revision: 'original', status: 'connected' } as const;
  const connected = { ...request, connection_id: connection.connection_id };
  const response = {
    request_id: request.request_id, session_id: request.session_id, context_revision: request.context_revision,
    draft_revision: request.draft.revision, connection_id: 'grant-a', grant_revision: 2, profile_revision: 'rotated',
    status: 'suggested', completion: ' and send', prediction_id: 'pred-1', context_truncated: false,
    usage: { prediction_units: 1 }, expires_at: 9999999999,
  };

  it.each([{}, { ...connection, status: 'pending' }, { ...connection, connection_id: '' },
    { ...connection, profile_revision: '' }, { ...connection, grant_revision: 0 }])(
    'rejects incomplete exchange responses before persistence (%o)', async result => {
      const { client, fetch } = setup();
      fetch.mockResolvedValueOnce(Response.json(result));
      await expect(client.exchange(flow, new URLSearchParams('state=state&request_id=request&code=code'), 'owner'))
        .rejects.toMatchObject({ code: 'invalid_response', status: 502 });
    });

  it('uses a stored exchange, overwrites the browser user and accepts a rotated profile revision', async () => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(Response.json(connection)).mockResolvedValueOnce(Response.json(response));
    const saved = await client.exchange(flow, new URLSearchParams('state=state&request_id=request&code=code'), 'owner');
    const payload = { ...connected, user_id: 'browser' };
    expect(await client.predictForSession('owner', saved, payload)).toEqual(response);
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({ ...connected, user_id: 'owner' });
  });

  it('allows an explicit product-only session with no connection', async () => {
    const { client, fetch } = setup();
    const product = { ...response, connection_id: null, grant_revision: 0, profile_revision: '' };
    fetch.mockResolvedValueOnce(Response.json(product));
    expect(await client.predictForSession('owner', null, request)).toEqual(product);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).connection_id).toBeNull();
  });

  it('rejects stale, forged, missing and malformed bindings before contacting Clone', async () => {
    const { client, fetch } = setup();
    for (const body of [request, { ...request, connection_id: null }, { ...request, connection_id: 'other' }]) {
      await expect(client.predictForSession('owner', connection, body))
        .rejects.toMatchObject({ status: 403, code: 'connection_mismatch' });
    }
    await expect(client.predictForSession('owner', null, connected)).rejects.toMatchObject({ code: 'connection_mismatch' });
    for (const invalid of [{ grant_revision: 0 }, { profile_revision: '' }, { connection_id: '' }]) {
      await expect(client.predictForSession('owner', { ...connection, ...invalid }, connected))
        .rejects.toMatchObject({ code: 'invalid_connection' });
    }
    await expect(client.predictForSession('owner', null, {} as CompletionRequest)).rejects.toMatchObject({ code: 'invalid_request' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { request_id: 'previous' }, { session_id: 'stale' }, { context_revision: '2' }, { draft_revision: 2 },
    { connection_id: null }, { grant_revision: 3 }, { profile_revision: '' }, { profile_revision: null },
  ])('drops an unrelated response without retrying (%o)', async changed => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(Response.json({ ...response, ...changed }));
    await expect(client.predictForSession('owner', connection, connected))
      .rejects.toMatchObject({ code: 'response_identity_mismatch', status: 502 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('never falls back to product context after a change in approved sources', async () => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(Response.json({ detail: { code: 'context_changed_reconnect' } }, { status: 409 }));
    await expect(client.predictForSession('owner', connection, connected))
      .rejects.toMatchObject({ code: 'context_changed_reconnect', status: 409 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('refuses personal context on a product-only response', async () => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(Response.json({ ...response, connection_id: null, grant_revision: 0 }));
    await expect(client.predictForSession('owner', null, request)).rejects.toMatchObject({ code: 'response_identity_mismatch' });
  });
});

it('bounds a hung backend response, rejects excess work, and frees capacity after timeout', async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(() => new Promise(() => {}));
    const client = new CloneClient({ apiKey: 'clnp_fixture', baseUrl: 'https://example.com', fetch,
      requestTimeoutMs: 100, maxConcurrentRequests: 1 });
    const first = client.predict('owner', request).catch(error => error);
    await expect(client.predict('owner', { ...request, request_id: 'other' })).rejects.toMatchObject({ code: 'client_capacity_exceeded' });
    await vi.advanceTimersByTimeAsync(100);
    expect(await first).toMatchObject({ code: 'prediction_timeout', status: 504 });
    expect(fetch.mock.calls[0]![1]!.signal?.aborted).toBe(true);
    fetch.mockResolvedValueOnce(Response.json({ status: 'recorded' }));
    expect(await client.usage()).toMatchObject({ status: 'recorded' });
  } finally { vi.useRealTimers(); }
});

it('propagates caller cancellation through a response body that ignores abort', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(new ReadableStream({ start() {} })));
  const client = new CloneClient({ apiKey: 'clnp_fixture', baseUrl: 'https://example.com', fetch });
  const abort = new AbortController();
  const pending = client.predict('owner', request, { signal: abort.signal });
  abort.abort();
  await expect(pending).rejects.toMatchObject({ code: 'prediction_cancelled' });
  expect(fetch.mock.calls[0]![1]!.signal?.aborted).toBe(true);
});
