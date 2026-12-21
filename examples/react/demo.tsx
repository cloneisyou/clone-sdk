import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AssistantRuntimeProvider, ComposerPrimitive, useExternalStoreRuntime } from '@assistant-ui/react';
import type { ThreadMessageLike } from '@assistant-ui/react';
import { TabCompletionInput } from '../../src/react.js';
import { CloneComposerInput } from '../../src/assistant-ui.js';
import { ClonePredictionError, createPredictionTransport } from '../../src/transport.js';
import { createEventTransport, type PendingSubmission } from '../../src/feedback.js';
import type { CompletionRequest, PredictionTransport } from '../../src/types.js';
import { CloneModeDemo } from './mode-demo.js';
import { ComposerEvents } from './composer-events.js';
import type { ComposerEvent } from './composer-events.js';
import { loadConnection, requiresReview } from './connection.js';

const fixture = new URLSearchParams(location.search).get('connected') !== '1';
const assistant = new URLSearchParams(location.search).get('assistant') === '1';
const sessionId = crypto.randomUUID();

function measure(body: Record<string, unknown>) {
  if (!fixture) void fetch('/api/clone/metrics', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, session_id: sessionId, observed_at: Date.now() }) }).catch(() => {});
}
type ConversationTurn = NonNullable<CompletionRequest['messages']>[number] & { role: 'user' | 'assistant' };

const mockTransport: PredictionTransport = async (request, { signal }) => {
  await new Promise(resolve => setTimeout(resolve, 50));
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  return { request_id: request.request_id, prediction_id: 'pred_' + request.request_id,
    session_id: request.session_id, connection_id: request.connection_id ?? null,
    draft_revision: request.draft.revision, context_revision: request.context_revision,
    profile_revision: request.connection_id ? 'fixture-profile' : '', grant_revision: request.connection_id ? 1 : 0, status: 'suggested',
    completion: request.artifact?.kind === 'video' ? ' 더 짧게 편집해줘.' : ' 결론부터 정리해줘.',
    expires_at: Math.floor(Date.now() / 1000) + 60, context_truncated: false, usage: { prediction_units: 1 } };
};

function Demo() {
  const [value, setValue] = useState('');
  const [kind, setKind] = useState<'video' | 'slides'>('video');
  const [revision, setRevision] = useState(1);
  const [connection, setConnection] = useState<string | null>(fixture ? '' : null);
  const [checkingConnection, setCheckingConnection] = useState(!fixture);
  const [review, setReview] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [allowEvaluation, setAllowEvaluation] = useState(false);
  const [shareGuidance, setShareGuidance] = useState(false);
  const enabled = connection !== null && !checkingConnection && !review && !clearing;
  const [receipts, setReceipts] = useState<string[]>([]);
  const [conversation, setConversation] = useState<ConversationTurn[]>([
    { role: 'assistant', content: '초안이 준비됐어요. 검토해주세요.', origin: 'agent' },
  ]);
  const [conversationRevision, setConversationRevision] = useState(1);
  const [error, setError] = useState('');
  const [faultsEnabled, setFaultsEnabled] = useState(false);
  const [fault, setFault] = useState('none');
  const [collectText, setCollectText] = useState(false);
  const shareEditedText = useRef(false);
  const [guidance, setGuidance] = useState('');
  const [lastRequest, setLastRequest] = useState('');
  const [task, setTask] = useState<PendingSubmission | null>(null);
  const [feedbackRevision, setFeedbackRevision] = useState('');
  const composer = useRef<HTMLDivElement>(null);
  const [events, setEvents] = useState<(ComposerEvent & { delivery: 'pending' | 'recorded' | 'failed' | 'cancelled' | 'fixture' })[]>([]);
  const eventTransport = useMemo(() => createEventTransport('/api/clone/events'), []);
  const telemetry = useMemo(() => new ComposerEvents((event, options) => {
    setEvents(items => [...items.slice(-99), { ...event, delivery: fixture ? 'fixture' : 'pending' }]);
    if (!fixture) return eventTransport(event, options);
  }, { get collectSubmittedText() { return shareEditedText.current; }, onDelivery: receipt => {
    if (fixture) return;
    const delivery = receipt.status;
    setEvents(items => items.map(item => item.event_id === receipt.event_id ? { ...item, delivery } : item));
    measure({ ...receipt, delivery });
  } }), [eventTransport]);
  useEffect(() => () => telemetry.reset(), [telemetry]);
  const resetAttribution = useCallback(() => {
    telemetry.reset();
    shareEditedText.current = false; setCollectText(false);
    setConfirmClear(false); setAllowEvaluation(false); setShareGuidance(false);
    setLastRequest(''); setFeedbackRevision(''); setGuidance(''); setTask(null); setEvents([]);
  }, [telemetry]);
  const observe = (event: Parameters<ComposerEvents['observe']>[0]) => {
    if (event.kind === 'presented') {
      setLastRequest(event.request_id); setGuidance(''); setShareGuidance(false);
    }
    telemetry.observe(event, composer.current?.querySelector('textarea')?.value ?? '');
  };
  const predictionTransport = useMemo<PredictionTransport>(() => fixture ? mockTransport : (request, options) =>
    createPredictionTransport('/api/clone/predict', {
      onMetric: metric => measure({ kind: 'metric', request_id: request.request_id,
        duration_ms: metric.durationMs, status: metric.status, outcome: metric.outcome, code: metric.code }),
    })(request, options), []);
  const transport = useMemo<PredictionTransport>(() => async (request, options) => {
    try {
      const result = await predictionTransport(request, options);
      if (!options.signal.aborted) setFeedbackRevision(result.feedback_revision ?? '');
      return result;
    } catch (cause) {
      if (!options.signal.aborted && cause instanceof ClonePredictionError) {
        if (request.connection_id && requiresReview(cause.code)) {
          resetAttribution(); setReview(true);
        } else if (cause.code === 'connection_mismatch' || cause.code === 'connection_busy') {
          resetAttribution(); setConnection(null);
          setError('Connection changed. Refresh the connection to resume suggestions. Manual send still works.');
        }
      }
      throw cause;
    }
  }, [predictionTransport, resetAttribution]);
  const context: Omit<CompletionRequest, 'draft' | 'mode' | 'request_id'> = {
    connection_id: connection || null, session_id: sessionId, context_revision: `${revision}:${conversationRevision}`, language: 'ko',
    messages: conversation,
    artifact: { kind, id: kind === 'video' ? 'timeline-1' : 'deck-1', revision: String(revision),
      selection: kind === 'video' ? 'clip-1 / 00:00–00:08' : 'slide-2', summary: '짧은 제품 소개 초안' },
  };
  function submitted(text: string) {
    const submission = telemetry.prepareSubmission(text);
    // The local receipt is the demo host's acknowledgement. Await your real send before confirming.
    setReceipts(items => [...items, text]);
    const origin = submission.confirm() ?? 'human';
    if (fixture) setTask(origin === 'human' ? null : submission);
    setConversation(items => [...items.slice(-29), { role: 'user', content: text, origin }]);
    setConversationRevision(n => n + 1);
  }
  const messages: ThreadMessageLike[] = conversation.map(({ role, content }) => ({
    role, content: [{ type: 'text', text: content }],
  }));
  const runtime = useExternalStoreRuntime({ messages, convertMessage: message => message, onNew: async message => {
    submitted(message.content.filter(part => part.type === 'text').map(part => part.text).join(''));
  } });
  async function connect() {
    setCheckingConnection(true); setError('');
    try {
      const response = await fetch('/api/clone/connect', { method: 'POST' });
      const data = await response.json();
      if (!response.ok || !data.authorizeUrl) throw new Error();
      location.assign(data.authorizeUrl);
    } catch {
      setConnection(null); setCheckingConnection(false);
      setError('Could not start the connection. Refresh the connection to try again.');
    }
  }
  useEffect(() => {
    if (!fixture) {
      measure({ kind: 'session' });
      const abort = new AbortController();
      void loadConnection(abort.signal).then(data => {
        if (abort.signal.aborted) return;
        setConnection(data.id); setReview(data.review); setFaultsEnabled(data.faultsEnabled);
      }).catch(() => { if (!abort.signal.aborted) setError('Example backend unavailable. Manual send still works.'); })
        .finally(() => { if (!abort.signal.aborted) setCheckingConnection(false); });
      return () => abort.abort();
    }
  }, []);
  async function disconnect(reconnect = false) {
    resetAttribution(); setCheckingConnection(true); setError('');
    try {
      const response = await fetch('/api/clone/disconnect', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ connection_id: connection }) });
      const result = await response.json();
      if (response.status === 404 && result.detail?.code === 'connection_not_found' && result.local_binding_removed === true) {
        setConnection(null); setReview(false); setCheckingConnection(false);
        setError('This app could not find your connection. Only the local link was removed. Revocation was not confirmed. Refresh the connection to continue.');
        return;
      }
      if (!response.ok || result.status !== 'revoked') throw new Error();
      setReview(false); setConnection('');
      if (reconnect) return connect();
      setCheckingConnection(false);
    } catch {
      setConnection(null); setReview(false); setCheckingConnection(false);
      setError('Could not confirm disconnect. Refresh the connection before trying again.');
    }
  }
  async function readConnection() {
    setCheckingConnection(true); setError('');
    try {
      const next = await loadConnection();
      if (next.id !== connection || next.review) resetAttribution();
      setConnection(next.id); setReview(next.review || (review && next.id === connection)); setFaultsEnabled(next.faultsEnabled);
    } catch {
      resetAttribution(); setConnection(null); setReview(false);
      setError('Could not refresh the connection. Manual send still works.');
    }
    finally { setCheckingConnection(false); }
  }
  async function clearFeedback() {
    if (!fixture && !confirmClear) return;
    setClearing(true); resetAttribution(); setError('');
    try {
      if (!fixture) {
        const response = await fetch('/api/clone/clear-feedback', { method: 'POST' });
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (result.status !== 'cleared' || !Number.isSafeInteger(result.deleted) || result.deleted < 0) throw new Error();
      }
      setConversationRevision(n => n + 1);
    } catch { setError('Could not confirm feedback deletion.'); }
    finally { setClearing(false); }
  }
  return <main style={{ maxWidth: 700, margin: '60px auto', font: '16px/1.6 system-ui', padding: 24 }}>
    <p style={{ color: '#64748b' }}>Clone · Tab Completion integration example</p>
    <h1>Complete your next instruction</h1>
    <p>{fixture ? 'Fixture mode: deterministic suggestions for interaction tests.' :
      'Connect your Clone account to choose which personal context to share. You can also use product context alone.'}</p>
    {!fixture && <p>This demo sends your draft, recent messages, selected context and behavior events to the Clone API.
      Use synthetic examples. Sending here creates a local demo receipt.</p>}
    {faultsEnabled && <label>Local proxy fault <select aria-label="Local proxy fault" value={fault} onChange={event => {
      const next = event.target.value;
      void fetch('/api/clone/test-fault', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fault: next }) }).then(response => {
          if (response.ok) { resetAttribution(); setFault(next); setRevision(n => n + 1); }
        }).catch(() => setError('Could not change the local test fault.'));
    }}>{['none', '503', '429', '402', 'network', 'malformed', 'timeout', 'latency'].map(value =>
      <option key={value} value={value}>{value}</option>)}</select></label>}
    <label>Context <select aria-label="Context" value={kind} onChange={event => {
      resetAttribution();
      setKind(event.target.value as 'video' | 'slides'); setRevision(n => n + 1);
    }}><option value="video">Video timeline example</option><option value="slides">Slide deck example</option></select></label>
    <p>Selected: {context.artifact?.selection} · revision {revision}</p>
    {!fixture && <details open={review || (!checkingConnection && connection === null)}>
      <summary>Optional personalization</summary>
      {review && <p role="status">Review your Clone sources to resume suggestions. Manual send still works.{' '}
        <button disabled={checkingConnection || clearing} onClick={() => void disconnect(true)}>Disconnect and reconnect Clone</button>
      </p>}
      <p>{connection === '' && <button disabled={checkingConnection || clearing} onClick={() => void connect()}>Connect Clone</button>}{' '}
        <button disabled={checkingConnection || clearing} onClick={() => void readConnection()}>Refresh connection</button>{' '}
        {connection && <button disabled={checkingConnection || clearing} onClick={() => void disconnect()}>Disconnect</button>}{' '}
        <span data-testid="connection">{checkingConnection ? 'Checking connection' : review ? 'Review required'
          : connection === null ? 'Connection unavailable' : connection ? 'Connected' : 'Product context'}</span></p>
    </details>}
    <p>Tab accepts a suggestion. You choose when to send.</p>
    <div ref={composer}>{assistant ? <AssistantRuntimeProvider runtime={runtime}><ComposerPrimitive.Root>
      <CloneComposerInput aria-label="Instruction" rows={5} context={context} transport={transport}
        enabled={enabled} onEvent={observe} onValueChange={next => telemetry.input(next)} />
      <ComposerPrimitive.Send>Send</ComposerPrimitive.Send>
    </ComposerPrimitive.Root></AssistantRuntimeProvider> : <form onSubmit={event => {
      event.preventDefault(); if (value.trim()) { submitted(value); setValue(''); }
    }}>
      <TabCompletionInput aria-label="Instruction" rows={5} value={value} onValueChange={next => { telemetry.input(next); setValue(next); }}
        context={context} transport={transport} enabled={enabled} onEvent={observe}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault(); event.currentTarget.form?.requestSubmit();
          }
        }} />
      <button type="submit">Send</button>
    </form>}</div>
    <p role="alert">{error}</p>
    <details><summary>{fixture ? 'Feedback loop · test fixture' : 'Feedback · Clone API'}</summary>
      {!fixture && <p>Clone receives prediction context and text-free behavior events for this app’s demo user.
        Saved feedback can affect later suggestions for this user.</p>}
      <fieldset disabled={!enabled}>
        <legend>{fixture ? 'Simulate a decision' : 'Share feedback with Clone'}</legend>
        <label><input type="checkbox" checked={collectText} onChange={event => {
          shareEditedText.current = event.target.checked; setCollectText(event.target.checked);
        }} /> {fixture ? 'Share edited submission text (optional)' :
          'Share the full edited prompt with Clone as feedback after I send it'}</label>
        {!fixture && <p><label><input type="checkbox" checked={allowEvaluation}
          onChange={event => setAllowEvaluation(event.target.checked)} /> Allow Clone to save my ratings and rejections</label></p>}
        <p><button disabled={!lastRequest || (!fixture && !allowEvaluation)}
          onClick={() => telemetry.feedback(lastRequest, { rating: 'positive' })}>Helpful</button>{' '}
          <button disabled={!lastRequest || (!fixture && !allowEvaluation)}
            onClick={() => telemetry.rejected(lastRequest, { reason: 'too_long' })}>Reject: too long</button></p>
        <label>Feedback guidance <input value={guidance} maxLength={1000} onChange={event => {
          setGuidance(event.target.value); setShareGuidance(false);
        }} /></label>{' '}
        {!fixture && <label><input type="checkbox" checked={shareGuidance} disabled={!guidance.trim()}
          onChange={event => setShareGuidance(event.target.checked)} /> Share this exact guidance and a negative rating with Clone</label>}
        <button disabled={!lastRequest || !guidance.trim() || (!fixture && !shareGuidance)} onClick={() => {
          telemetry.feedback(lastRequest, { rating: 'negative', guidance, content_opt_in: true });
          setGuidance(''); setShareGuidance(false);
        }}>Send feedback</button>
      </fieldset>
      {!fixture && <label><input type="checkbox" checked={confirmClear} disabled={clearing || checkingConnection || connection === null}
        onChange={event => setConfirmClear(event.target.checked)} /> Delete all saved Clone feedback for this app’s demo user</label>}{' '}
      <button disabled={clearing || checkingConnection || connection === null || (!fixture && !confirmClear)} onClick={() => void clearFeedback()}>
        {clearing ? 'Clearing feedback…' : 'Clear feedback'}
      </button>
      {fixture && task && <p>Simulate the host reporting the task result.{' '}
        <button onClick={() => { task.outcome('succeeded'); setTask(null); }}>Task succeeded</button>{' '}
        <button onClick={() => { task.outcome('failed'); setTask(null); }}>Task failed</button>
      </p>}
      <p>Injected feedback revision: <code data-testid="feedback-revision">{feedbackRevision || 'none'}</code></p>
    </details>
    <h2>Local demo sends</h2>
    <p data-testid="receipt-count">{receipts.length}</p>
    <ul>{receipts.map((text, index) => <li key={index}>{text}</li>)}</ul>
    <details><summary>{fixture ? 'Observation delivery · test fixture' : 'Observation delivery · Clone API'}</summary>
      <pre data-testid="observation-events">{JSON.stringify(events, null, 2)}</pre>
    </details>
  </main>;
}

createRoot(document.getElementById('root')!).render(<StrictMode>{new URLSearchParams(location.search).get('clone-mode') === '1' ? <CloneModeDemo /> : <Demo />}</StrictMode>);
