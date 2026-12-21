import type { components } from './generated/api-types.js';
import type { CompletionRequest, PredictionOutput, PredictionEvent } from './types.js';
import { ClonePredictionError, readResponse } from './http.js';
import { withDeadline } from './deadline.js';
import { verifyMediaReview } from './media.js';

export interface ConnectionFlow {
  requestId: string; state: string; codeVerifier: string; redirectUri: string; userId: string;
}

export type CloneConnection = components['schemas']['ConnectionExchangeOutput'];

function validConnection(connection: CloneConnection): boolean {
  return connection?.status === 'connected'
    && typeof connection.connection_id === 'string' && connection.connection_id.length > 0
    && typeof connection.profile_revision === 'string' && connection.profile_revision.length > 0
    && Number.isSafeInteger(connection.grant_revision) && connection.grant_revision > 0;
}

export class CloneClient {
  #key: string;
  #base: string;
  #fetch: typeof fetch;
  #timeout: number;
  #limit: number;
  #inFlight = 0;
  constructor(options: { apiKey: string; baseUrl: string; fetch?: typeof fetch; requestTimeoutMs?: number; maxConcurrentRequests?: number }) {
    if (typeof window !== 'undefined') throw new Error('CloneClient must only run on your server');
    const url = new URL(options.baseUrl);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
      throw new Error('Clone API must use HTTPS (loopback HTTP is development only)');
    }
    if (url.username || url.password || url.search || url.hash) throw new Error('Invalid Clone API URL');
    if (!options.apiKey.startsWith('clnp_')) throw new Error('An app-scoped Clone API key is required');
    this.#key = options.apiKey;
    this.#base = options.baseUrl.replace(/\/$/, '');
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#timeout = options.requestTimeoutMs ?? 15_000;
    this.#limit = options.maxConcurrentRequests ?? 16;
    if (!Number.isFinite(this.#timeout) || this.#timeout < 1 || this.#timeout > 30_000
      || !Number.isInteger(this.#limit) || this.#limit < 1 || this.#limit > 1000) throw new Error('Invalid Clone request limits');
  }

  private async call<T>(path: string, body?: unknown, signal?: AbortSignal, timeout = this.#timeout): Promise<T> {
    if (this.#inFlight >= this.#limit) throw new ClonePredictionError('client_capacity_exceeded', 503);
    this.#inFlight++;
    try {
      return await withDeadline(async boundedSignal => {
        const response = await this.#fetch(this.#base + '/v1' + path, {
          method: body === undefined ? 'GET' : 'POST', signal: boundedSignal,
          headers: { Authorization: 'Bearer ' + this.#key, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return await readResponse(response) as T;
      }, timeout, signal);
    } finally { this.#inFlight--; }
  }

  async predict(userId: string, request: CompletionRequest, options: { signal?: AbortSignal } = {}): Promise<PredictionOutput> {
    // The authenticated server identity always overwrites any untrusted body user_id.
    const output = await this.call<PredictionOutput>('/predictions', { ...request, user_id: userId }, options.signal,
      (request.artifact?.media?.length || request.artifact?.images?.length) ? 180_000 : this.#timeout);
    await verifyMediaReview(request, output);
    return output;
  }
  /** Use the current authenticated user's stored exchange result, or explicit null for product context. */
  async predictForSession(userId: string, connection: CloneConnection | null, request: CompletionRequest,
    options: { signal?: AbortSignal } = {}): Promise<PredictionOutput> {
    if (connection !== null && !validConnection(connection)) {
      throw new ClonePredictionError('invalid_connection', 400);
    }
    if (!request?.draft || typeof request.draft !== 'object') throw new ClonePredictionError('invalid_request', 400);
    const connectionId = connection?.connection_id ?? null;
    if ((request.connection_id ?? null) !== connectionId) throw new ClonePredictionError('connection_mismatch', 403);
    const { request_id, session_id, context_revision, draft: { revision } } = request;
    const grant = connection?.grant_revision ?? 0;
    const result = await this.predict(userId, { ...request, connection_id: connectionId }, options);
    // The profile revision is opaque and may rotate while the same grant remains valid.
    if (result.request_id !== request_id || result.session_id !== session_id
      || result.context_revision !== context_revision || result.draft_revision !== revision
      || result.connection_id !== connectionId || result.grant_revision !== grant
      || typeof result.profile_revision !== 'string' || Boolean(result.profile_revision) !== Boolean(connection)) {
      throw new ClonePredictionError('response_identity_mismatch', 502);
    }
    return result;
  }
  async recordEvent(userId: string, event: Omit<PredictionEvent, 'user_id'>): Promise<components['schemas']['EventOutput']> {
    const result = await this.call<components['schemas']['EventOutput']>('/prediction-events', { ...event, user_id: userId });
    if (result.status !== 'recorded') throw new ClonePredictionError('invalid_response', 502);
    return result;
  }
  async clearFeedback(userId: string): Promise<components['schemas']['FeedbackClearOutput']> {
    const result = await this.call<components['schemas']['FeedbackClearOutput']>('/prediction-feedback/clear', { user_id: userId });
    if (result.status !== 'cleared' || !Number.isSafeInteger(result.deleted) || result.deleted < 0) {
      throw new ClonePredictionError('invalid_response', 502);
    }
    return result;
  }
  cancel(userId: string, requestId: string): Promise<components['schemas']['CancelOutput']> {
    return this.call('/predictions/' + encodeURIComponent(requestId) + '/cancel', { user_id: userId });
  }
  async revoke(userId: string, connectionId: string): Promise<components['schemas']['RevokeOutput']> {
    const result = await this.call<components['schemas']['RevokeOutput']>(
      '/connections/' + encodeURIComponent(connectionId) + '/revoke', { user_id: userId });
    if (result.status !== 'revoked') throw new ClonePredictionError('invalid_response', 502);
    return result;
  }
  usage(): Promise<components['schemas']['UsageOutput']> {
    return this.call('/usage');
  }

  async connect(userId: string, redirectUri: string): Promise<{ authorizeUrl: string; flow: ConnectionFlow }> {
    const codeVerifier = randomToken();
    const state = randomToken();
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
    const codeChallenge = base64url(new Uint8Array(hash));
    const body: components['schemas']['ConnectionStart'] = {
      user_id: userId, redirect_uri: redirectUri, state, code_challenge: codeChallenge,
    };
    const result = await this.call<components['schemas']['ConnectionStartOutput']>('/connections', body);
    return { authorizeUrl: result.authorize_url,
      flow: { requestId: result.request_id, state, codeVerifier, redirectUri, userId } };
  }

  exchange(flow: ConnectionFlow, callback: URLSearchParams, authenticatedUserId: string): Promise<CloneConnection> {
    if (flow.userId !== authenticatedUserId || callback.get('state') !== flow.state
      || callback.get('request_id') !== flow.requestId || !callback.get('code')) {
      throw new ClonePredictionError('invalid_connect_callback', 400);
    }
    return this.call<CloneConnection>('/connections/exchange', {
      request_id: flow.requestId, user_id: authenticatedUserId, redirect_uri: flow.redirectUri,
      code_verifier: flow.codeVerifier, code: callback.get('code'),
    }).then(connection => {
      if (!validConnection(connection)) throw new ClonePredictionError('invalid_response', 502);
      return connection;
    });
  }
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function randomToken(): string { return base64url(crypto.getRandomValues(new Uint8Array(48))); }
