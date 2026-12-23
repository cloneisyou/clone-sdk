# Reliability and limits

## Your composer must keep working

Mount the editor and process typing, attachments, Undo, IME and manual send independently of Clone. Never await prediction in the normal send path, disable the input during prediction, or gate the whole product on Clone health. Hide suggestions on failures. Telemetry is best effort.

In JavaScript, `CompletionController` and the server `CloneClient` default to 15 seconds for text (up to 30 seconds) and 180 seconds for images or original video and audio. A shorter `requestTimeoutMs` on `CompletionController` also limits media requests.

`CloneModeController` uses 15 seconds by default and allows up to 30 seconds, including for media. If a prediction times out, Clone mode stops without submitting it.

The server deadline includes reading the response body. The reusable server client limits concurrent requests to 16 by default and fails fast on saturation. The controller drops expired, canceled and identity-mismatched results. Recovery does not send anything automatically. A request whose outcome is unknown must retain its ID and body for reconciliation.

## Host responsibilities

- Derive the user from your authenticated session on the server. Pass that user's stored connection or an explicit `null` for product-only context. Keep app keys on the server. A changed profile revision alone does not invalidate a grant.
- Mount `CloneComposerInput` inside your existing assistant-ui composer. Use `onValueChange` for applied edits even if the browser emits no native input event. The host form owns submission. During animation, the visible prefix can be shorter than the full completion.
- For a synchronous send, record submission after success and before the draft changes. For an asynchronous send, call `prepareSubmission` before dispatch and confirm only after the host accepts it. Report an outcome only after observing it. Reset tracking on user, thread or connection changes. [Feedback delivery](feedback.md) covers consent and retries.
- Bind [Clone mode](clone-mode.md) to one user and thread. Show the candidate and Stop control. Call `start` only on an explicit action. Return success only for a confirmed send. Never retry a send whose outcome is unknown. After a host turn finishes, call `update` with fresh context before `turnCompleted`.
- Limit diagnostics and error reporting to safe codes, status and timing. Keep drafts, identifiers, credentials and raw response bodies out of logs.
- Preparing media is local. A prediction can upload the original audio or video as well as previews. Obtain consent for the selected sources and check [review coverage](context-mapping.md) before showing a candidate.

## Configured limits are not measured capacity

The developer console reports your app's current requests-per-minute limit and prediction time limit. These are configured limits, not a guarantee of sustained throughput, active users or an SLA.

Before increasing traffic, measure latency, accepted versus rejected requests, timeouts and normal composer behavior in your integration. Ask Clone for a capacity review when your expected peak exceeds the app limit.

Use optional `onMetric` on `createPredictionTransport` to observe duration, outcome and HTTP status without logging draft text. The [pilot validation guide](pilot-validation.md) covers real proxy fault injection and opt-in measurements.

## Errors

| Status / code | Integration behavior |
| --- | --- |
| 402 quota or configured hard limit | Hide suggestions; preserve manual input/send; do not activate payment automatically |
| 429 `rate_limited` | Observe `Retry-After`; avoid per-keystroke retry loops |
| 503 `prediction_capacity_exceeded` | Service temporarily at capacity; request rejected without a billable suggestion |
| 503 `client_capacity_exceeded` | SDK client's local concurrency bound reached |
| 502 / 503 / 504 | Hide candidate and preserve core service; reconcile the original ID if settlement is unknown |
| malformed JSON / network / never returns | Bound the request and show no candidate; never lose the draft |
| Revoked or missing connection on prediction | Drop the candidate, pause personalization and offer [connection review](agent-integration.md). Keep the saved link for revocation. |

## Required outage test

Inject 503, 429, 402, network failure, malformed JSON and a never-resolving request into the real customer proxy. Type and edit text, use Undo/IME, ensure Tab without a candidate traverses focus, and send the exact draft once. Restore the proxy and verify fresh Tab acceptance without sending. Check both empty and nonempty drafts. Test Clone mode separately: Stop, input, expiry and a pending unknown send must not cause duplicate submission.

SDK fixture tests do not establish that an external customer's composer obeys these rules. Inspect its integration and exercise the actual product before asserting customer-service resilience.
