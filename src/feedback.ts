import type { PredictionEvent } from './types.js';
import { ClonePredictionError, readResponse } from './http.js';
import { withDeadline } from './deadline.js';

export type FeedbackEvent = Omit<PredictionEvent, 'user_id'>;
export type EventTransport = (event: FeedbackEvent, options: { signal: AbortSignal }) => Promise<void>;
type Observation = { request_id: string; kind: 'presented' | 'accepted' | 'dismissed' };
export type FeedbackEvaluation = Pick<FeedbackEvent, 'rating' | 'reason' | 'guidance' | 'content_opt_in'>;
export type FeedbackReceipt = { event_id: string; request_id: string; kind: FeedbackEvent['kind'];
  observed_at: number; status: 'recorded' | 'failed' | 'cancelled' };
type Origin = 'human' | 'accepted_prediction' | 'edited_prediction';
type Attribution = { requestId: string; submitted: boolean };
export interface PendingSubmission {
  /** After the host accepts the send. Null means this send is stale or already confirmed. */
  confirm(): Origin | null;
  /** After confirmation, report one observed host result for this prediction. */
  outcome(result: 'succeeded' | 'failed'): string | undefined;
}

/** Browser -> authenticated host proxy. No app key belongs in this transport. */
export function createEventTransport(url: string, options: {
  fetch?: typeof fetch; requestTimeoutMs?: number; maxConcurrentRequests?: number;
} = {}): EventTransport {
  const fetcher = options.fetch ?? globalThis.fetch;
  const timeout = options.requestTimeoutMs ?? 2000;
  const limit = options.maxConcurrentRequests ?? 4;
  if (!Number.isFinite(timeout) || timeout < 1 || timeout > 30_000 || !Number.isInteger(limit) || limit < 1 || limit > 32) {
    throw new Error('Invalid feedback transport limits');
  }
  let inFlight = 0;
  return async (event, { signal }) => {
    if (inFlight >= limit) throw new ClonePredictionError('event_capacity_exceeded', 503);
    // Serialize once: every retry has exactly the same ID and body.
    const body = JSON.stringify(event);
    inFlight++;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          await withDeadline(async boundedSignal => {
            const response = await fetcher(url, { method: 'POST', credentials: 'same-origin', signal: boundedSignal,
              headers: { 'Content-Type': 'application/json' }, body });
            const result = await readResponse(response) as { status?: unknown };
            if (result.status !== 'recorded') throw new ClonePredictionError('invalid_event_response', 502);
          }, timeout, signal);
          return;
        } catch (error) {
          const transient = error instanceof TypeError || error instanceof ClonePredictionError
            && (error.status === 429 || error.status >= 500) && !error.code.startsWith('invalid_');
          if (signal.aborted || !transient || attempt >= 2) throw error;
          await withDeadline(() => new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1))), 1000, signal);
        }
      }
    } finally { inFlight--; }
  };
}

/** Attribution is local. Text collection is off unless explicitly enabled. */
export class FeedbackTracker {
  private accepted: { source: Attribution; before: string; inserted: string | null; edited: boolean } | null = null;
  private scope = new AbortController();
  constructor(private readonly deliver: (event: FeedbackEvent, options: { signal: AbortSignal }) => unknown,
    private readonly options: {
      collectSubmittedText?: boolean;
      onDelivery?: (receipt: FeedbackReceipt) => unknown;
    } = {}) {}

  private emit(request_id: string, kind: FeedbackEvent['kind'], values: Partial<FeedbackEvent> = {}) {
    const event: FeedbackEvent = { ...values, event_id: crypto.randomUUID(), request_id, kind };
    const signal = this.scope.signal;
    const observed_at = Date.now();
    const receipt = (status: 'recorded' | 'failed' | 'cancelled') => {
      try { void Promise.resolve(this.options.onDelivery?.({ event_id: event.event_id, request_id, kind, observed_at, status })).catch(() => {}); }
      catch { /* diagnostics never control typing */ }
    };
    try {
      void Promise.resolve(this.deliver(event, { signal })).then(() => receipt(signal.aborted ? 'cancelled' : 'recorded'),
        () => receipt(signal.aborted ? 'cancelled' : 'failed'));
    } catch { receipt(signal.aborted ? 'cancelled' : 'failed'); }
    return event.event_id;
  }

  observe(event: Observation, before: string) {
    if (event.kind === 'accepted') this.accepted = {
      source: { requestId: event.request_id, submitted: false }, before, inserted: null, edited: false,
    };
    this.emit(event.request_id, event.kind);
  }
  input(value: string) {
    const accepted = this.accepted;
    if (!accepted) return;
    if (accepted.inserted === null) { accepted.inserted = value; return; }
    if (!value.trim() || value === accepted.before) { this.accepted = null; return; }
    if (value !== accepted.inserted && !accepted.edited) {
      accepted.edited = true;
      this.emit(accepted.source.requestId, 'edited');
    }
  }
  /** Snapshot before an asynchronous send. A failed send needs no confirmation and emits nothing. */
  prepareSubmission(value: string): PendingSubmission {
    const accepted = this.accepted;
    const origin = !accepted || accepted.inserted === null || !value.trim() || value === accepted.before
      ? 'human' : value === accepted.inserted ? 'accepted_prediction' : 'edited_prediction';
    const text = origin === 'edited_prediction' && this.options.collectSubmittedText && Array.from(value).length <= 4000
      ? value : undefined;
    return this.pending(accepted?.source, origin, text);
  }
  private pending(source: Attribution | undefined, origin: Origin, text?: string): PendingSubmission {
    const signal = this.scope.signal;
    let state: 'pending' | 'confirmed' | 'done' = 'pending';
    return {
      confirm: () => {
        if (signal.aborted || state !== 'pending' || source?.submitted) return null;
        if (this.accepted?.source === source) this.accepted = null;
        state = 'confirmed';
        if (source && origin !== 'human') {
          source.submitted = true;
          this.emit(source.requestId, 'submitted', { submission_origin: origin,
            ...(text && this.options.collectSubmittedText ? { final_text: text, content_opt_in: true } : {}) });
          text = undefined;
        }
        return origin;
      },
      outcome: result => {
        if (signal.aborted || state !== 'confirmed' || !source || origin === 'human') return;
        state = 'done';
        return this.outcome(source.requestId, result);
      },
    };
  }
  /** Call only AFTER a synchronous send succeeds, before the next draft changes. */
  submitted(value: string): Origin {
    return this.prepareSubmission(value).confirm() ?? 'human';
  }
  /** An explicit quality decision, separate from Escape, blur and expiry. */
  rejected(requestId: string, evaluation: FeedbackEvaluation = {}) { return this.evaluate(requestId, 'rejected', evaluation); }
  feedback(requestId: string, evaluation: FeedbackEvaluation) { return this.evaluate(requestId, 'feedback', evaluation); }
  private evaluate(requestId: string, kind: 'rejected' | 'feedback', evaluation: FeedbackEvaluation) {
    if (evaluation.guidance && !evaluation.content_opt_in) throw new Error('Feedback guidance requires content_opt_in');
    return this.emit(requestId, kind, evaluation);
  }
  /** Caller must observe the actual downstream task result; SDK does not infer it. */
  outcome(requestId: string, result: 'succeeded' | 'failed') { return this.emit(requestId, 'outcome', { outcome: result }); }
  /** Account/thread/connection changes cancel outstanding old-scope delivery. */
  reset() { this.accepted = null; this.scope.abort(); this.scope = new AbortController(); }
}
