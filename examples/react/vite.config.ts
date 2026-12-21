import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { CloneClient } from '../../src/server.js';
import { ClonePredictionError } from '../../src/transport.js';
import type { CloneConnection, ConnectionFlow } from '../../src/server.js';
import { createPilotRecorder, createPredictionSources } from './pilot-observations.js';
import { requiresReview } from './connection.js';

const port = Number(process.env.CLONE_SDK_DEMO_PORT || 4317);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid CLONE_SDK_DEMO_PORT');
const origin = `http://127.0.0.1:${port}`;

// Loopback-only integration example. Replace this explicit fixture identity and
// in-memory session with your application's authenticated session in production.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  server: { host: '127.0.0.1', port, strictPort: true },
  plugins: [{ name: 'clone-local-customer-backend', configureServer(server) {
    if (process.env.CLONE_DEMO_BACKEND !== '1') return;
    if (!process.env.CLONE_API_URL || !process.env.CLONE_APP_KEY) {
      throw new Error('Connected demo requires server-only CLONE_API_URL and CLONE_APP_KEY');
    }
    const client = new CloneClient({ baseUrl: process.env.CLONE_API_URL, apiKey: process.env.CLONE_APP_KEY });
    const user = 'demo-customer-user';
    const faultsEnabled = process.env.CLONE_DEMO_FAULTS === '1';
    const faults = new Set(['none', '503', '429', '402', 'network', 'malformed', 'timeout', 'latency']);
    let fault = 'none';
    const providerSource = process.env.CLONE_DEMO_PROVIDER_MODE === 'live' ? 'live' : 'fixture';
    const predictionSources = createPredictionSources(providerSource);
    const record = createPilotRecorder(process.env.CLONE_SDK_METRICS_FILE, providerSource, process.env.CLONE_SDK_PILOT_LABEL);
    let flow: ConnectionFlow | null = null;
    let connection: CloneConnection | null = null;
    let changingConnection = false;
    let review = false;
    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url ?? '/', origin);
      if (!url.pathname.startsWith('/api/clone/') && url.pathname !== '/callback') return next();
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      const json = (status: number, body: unknown) => {
        if (!res.destroyed) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); }
      };
      const changing = ['/api/clone/connect', '/callback', '/api/clone/disconnect'].includes(url.pathname);
      if (changing && changingConnection) return json(409, { detail: { code: 'connection_busy' } });
      if (changing) changingConnection = true;
      try {
        if (req.method === 'POST' && req.headers.origin !== origin) {
          return json(403, { detail: { code: 'invalid_origin' } });
        }
        if (url.pathname === '/callback' && req.method === 'GET') {
          if (!flow) return json(400, { detail: { code: 'missing_connect_session' } });
          // Only a callback matching this flow may consume it. A stale tab can arrive after a new start.
          if (url.searchParams.get('state') !== flow.state || url.searchParams.get('request_id') !== flow.requestId) {
            return json(400, { detail: { code: 'invalid_connect_callback' } });
          }
          const exchange = client.exchange(flow, url.searchParams, user);
          flow = null;
          connection = await exchange; review = false;
          res.writeHead(303, { Location: '/?connected=1' }); res.end(); return;
        }
        if (url.pathname === '/api/clone/state' && req.method === 'GET') {
          return json(200, { connection_id: connection?.connection_id ?? null, faults_enabled: faultsEnabled,
            reconnect_required: review });
        }
        if (url.pathname === '/api/clone/usage' && req.method === 'GET') return json(200, await client.usage());
        if (req.method !== 'POST') return json(405, { detail: { code: 'method_not_allowed' } });
        if (url.pathname === '/api/clone/connect') {
          if (connection) return json(409, { detail: { code: 'disconnect_before_reconnecting' } });
          const started = await client.connect(user, origin + '/callback');
          flow = started.flow;
          return json(200, { authorizeUrl: started.authorizeUrl });
        }
        if (url.pathname === '/api/clone/clear-feedback') return json(200, await client.clearFeedback(user));
        let raw = '';
        for await (const chunk of req) {
          raw += chunk; if (Buffer.byteLength(raw) > 300_000) return json(413, { detail: { code: 'body_too_large' } });
        }
        const body = JSON.parse(raw);
        if (url.pathname === '/api/clone/disconnect') {
          if (!connection || body.connection_id !== connection.connection_id) {
            return json(403, { detail: { code: 'connection_mismatch' } });
          }
          flow = null;
          review = true;
          try {
            const result = await client.revoke(user, connection.connection_id);
            connection = null; review = false; return json(200, { status: result.status });
          } catch (error) {
            // No grant for this app and subject. Forget the unusable link without claiming revocation.
            if (!(error instanceof ClonePredictionError && error.status === 404 && error.code === 'connection_not_found')) {
              throw error;
            }
            connection = null; review = false;
            return json(404, { detail: { code: error.code }, local_binding_removed: true });
          }
        }
        if (url.pathname === '/api/clone/test-fault' && faultsEnabled) {
          if (!faults.has(body.fault)) return json(400, { detail: { code: 'invalid_test_fault' } });
          fault = body.fault; return json(200, { fault });
        }
        if (url.pathname === '/api/clone/metrics') {
          const source = body.kind === 'session' ? providerSource : predictionSources.get(body.request_id);
          // Unattributed observations cannot be counted as live usage. Source
          // comes from server-owned prediction admission, never a browser label.
          if (source) record({ ...body, source });
          return json(200, { status: 'recorded' });
        }
        if (url.pathname === '/api/clone/events') {
          // Preserve the client event ID so a retry cannot create a second observation.
          const { observed_at, session_id, ...event } = body;
          try {
            const result = await client.recordEvent(user, event);
            const source = predictionSources.get(event.request_id);
            if (source) record({ ...event, observed_at, session_id, source, delivery: 'recorded' });
            return json(200, result);
          } catch (error) {
            const source = predictionSources.get(event.request_id);
            if (source) record({ ...event, observed_at, session_id, source, delivery: 'failed' }); throw error;
          }
        }
        if (url.pathname === '/api/clone/predict') {
          if (changingConnection) return json(409, { detail: { code: 'connection_busy' } });
          const current = connection;
          if ((body.connection_id ?? null) !== (current?.connection_id ?? null)) {
            return json(403, { detail: { code: 'connection_mismatch' } });
          }
          if (review) return json(409, { detail: { code: 'context_changed_reconnect' } });
          record({ kind: 'prediction', request_id: body.request_id, session_id: body.session_id,
            source: predictionSources.register(body.request_id, fault !== 'none') });
          if (fault === 'network') { res.destroy(); return; }
          if (fault === 'timeout') {
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{'); return;
          }
          if (fault === 'malformed') {
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{invalid'); return;
          }
          if (['402', '429', '503'].includes(fault)) {
            res.setHeader('Retry-After', '1');
            return json(Number(fault), { detail: { code: fault === '429' ? 'rate_limited' : 'test_outage' } });
          }
          if (fault === 'latency') await new Promise(resolve => setTimeout(resolve, 5000));
          if (res.destroyed) return;
          const abort = new AbortController();
          res.on('close', () => { if (!res.writableEnded) abort.abort(); });
          if (current !== connection || changingConnection || review) return json(403, { detail: { code: 'connection_mismatch' } });
          const prediction = await client.predictForSession(user, current, body, { signal: abort.signal }).catch(error => {
            if (current && current === connection && error instanceof ClonePredictionError && requiresReview(error.code)) review = true;
            throw error;
          });
          if (current !== connection || changingConnection || review) return json(403, { detail: { code: 'connection_mismatch' } });
          return json(200, prediction);
        }
        return json(404, { detail: { code: 'not_found' } });
      } catch (error) {
        return json(error instanceof ClonePredictionError ? error.status : 500,
          { detail: { code: error instanceof ClonePredictionError ? error.code : 'example_backend_error' } });
      } finally {
        if (changing) changingConnection = false;
      }
    });
  } }],
});
