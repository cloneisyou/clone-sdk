# Feedback loop

Use the same authenticated product user for [predictions](https://clone.is/docs/personalization) and [observation events](https://clone.is/docs/api-reference#observation-events). Carry the original `request_id` through each action. Send a new `event_id` per observation and reuse it only when retrying that same observation. Missing delivery leaves the result unknown.

| What happened in your product | What to record |
| --- | --- |
| A suggestion appeared | `presented` |
| The user inserted it with Tab | `accepted` |
| The user changed the inserted draft | `edited` once, without keystrokes |
| The suggestion was dismissed | `dismissed`. Keep Escape, blur or expiry separate from explicit rejection. |
| The user chose Reject or rated the suggestion | `rejected` or `feedback` |
| Your product accepted a send using that suggestion | `submitted` with its origin. Edited text requires separate opt-in. |
| The task actually succeeded or failed | `outcome` linked to that submission. Omit unknown results. |

## Host integration

With **npm 0.8.1**, call `submitted(text)` after successful submission, while the tracker still represents the draft that was sent. For an asynchronous send, keep that draft's tracker and request ID separate from the next draft until the acknowledgement arrives. Ignore late acknowledgements after a user, thread or connection change.

```ts
import { FeedbackTracker, createEventTransport } from '@clone-ai/prompt-prediction';

const feedback = new FeedbackTracker(createEventTransport('/api/clone/events'), {
  collectSubmittedText: false, // default: no submitted text collection
  onDelivery: receipt => diagnostics.record(receipt), // content-free
});
// Create the tracker once per identity scope, not on every render.
// Supply onEvent and onValueChange to the composer component/controller.
const onEvent = event => feedback.observe(event, draft);
const onValueChange = value => {
  feedback.input(value); // includes SDK insertion, human edits and Undo
  setDraft(value);
};
// Call only AFTER the existing host send succeeds.
function onHostSendSucceeded(text) {
  const origin = feedback.submitted(text);
  conversation.append({ role: 'user', content: text, origin });
}
```

For React, pass both callbacks to `TabCompletionInput` or `useTabCompletion`. For a headless/custom editor, call `feedback.input(nextValue)` immediately after applying an accepted suggestion and after every later value change. Programmatic insertion does not necessarily emit a native DOM `input` event; listening only to DOM typing events is insufficient. Keep the tracker stable between renders and reset it when the identity scope changes.

The authenticated host route calls `clone.recordEvent(session.user.id, body)`. Python uses `client.record_event(session.user.id, body)`. The backend supplies the subject, verifies the request belongs to that user and enforces consent for text. Derive task outcomes from the host's actual task state. Keep app keys on the server.

Call `feedback.reset()` on logout/account/thread/connection changes before rebinding context. Old-scope delivery is aborted and local attribution cleared. Undo back to the original draft or clearing removes attribution without calling it quality rejection. Submission and collection must never trigger a send.

### Delayed sends in the source checkout

**Unreleased.** This checkout adds `prepareSubmission` for hosts that clear the editor or accept a new suggestion while a send is pending. Prepare it when the user explicitly chooses Send. Confirm only after your existing host send succeeds. In this example `host.send` resolves with an acknowledged task or throws on failure.

```ts
async function onSend(text: string) {
  const pending = feedback.prepareSubmission(text);
  const task = await host.send(text);
  const origin = pending.confirm();
  if (origin === null) return; // stale scope or duplicate acknowledgement
  conversation.append({ role: 'user', content: text, origin });
  if (origin !== 'human') {
    task.onResult(result => {
      if (result === 'succeeded' || result === 'failed') pending.outcome(result);
    });
  }
}
```

Discard an unconfirmed handle if a send fails. Unknown results require reconciliation by the host. A handle can report one submission and one observed outcome. It keeps the original request identity even when another suggestion is accepted. Calling `reset()` invalidates outstanding handles. Edited text is eligible only when collection is enabled both at preparation and at confirmation.

## Explicit feedback

```ts
feedback.rejected(requestId, { reason: 'too_long' });
feedback.feedback(requestId, { rating: 'positive' });
// Only when the host has opted into content collection for this user:
feedback.feedback(requestId, {
  rating: 'negative', guidance: 'Keep it to one short sentence.', content_opt_in: true,
});
feedback.outcome(requestId, 'succeeded'); // the host must observe the actual task result
```

Kinds: `presented`, `accepted`, `edited`, `dismissed`, `submitted`, `rejected`, `feedback`, `outcome`. Presented means offered, not read; accepted means inserted, not sent. Escape/blur/expiry/silence is not explicit rejection. Sending is not task success. Automatic prompts are agent-origin, not manual acceptance or independently human-written preferences.

Ratings: `positive`, `negative`. Reasons: `too_long`, `too_short`, `wrong_intent`, `wrong_language`, `incorrect`, `other`. Guidance has a 1,000-character limit and requires `content_opt_in: true`. With `collectSubmittedText: true`, the tracker sends `final_text` only after an edited prediction-assisted draft is successfully sent. The API limits it to 4,000 Unicode characters. Longer edits send submission attribution only, so optional text collection cannot prevent the event from being recorded. It never uploads per-character text, an unfinished edit or unchanged generated text. The API validates field/kind combinations.

## Server memory and forgetting

Only explicit evaluations/rejections and opted-in edited successful submissions enter encrypted memory. Behavior counts and host-reported outcomes are separate observations, not automatic preference labels. At most six recent records from the same app/user/connection grant enter the next new prediction. Basic and connected evidence stay separate. Current input, conversation and supplied preferences get the token envelope first. Feedback is untrusted evidence; edited submissions are past-task examples, not permanent preferences. No cross-customer pooling or model-weight training occurs.

The response's `feedback_revision` identifies the records actually injected; empty means none. `feedback_enabled: false` omits feedback for a baseline/control. Replay retains its original response and revision. Memory expires after 30 days, with at most 50 records per app/user and hourly expiry cleanup.

```ts
await clone.clearFeedback(session.user.id); // authenticated host server
```

```python
client.clear_feedback(authenticated_user_id)  # or await the async client
```

Clearing removes evidence and advances a user-scoped fence. Late old-prediction events cannot restore it. Replays and in-flight results that used cleared evidence are rejected. Content-free behavior receipts and billing remain intact; feedback does not generate or reverse a billable prediction.

Pause suggestions as soon as the user confirms clearing. Cancel pending delivery, reset attribution and hide any current candidate. Keep manual sending available while the request is in flight, even if the composer regains focus. After a confirmed clear, advance the context revision before enabling fresh suggestions. Report a failed clear to the user.

## Delivery and validation

The browser transport has a two-second deadline per attempt and at most four concurrent deliveries. Network/429/5xx failures get at most two retries with the same event ID/body. Terminal identity/validation errors are not retried. Delivery is in-memory best effort, not a durable offline queue. `onDelivery` reports recorded/failed/cancelled without text. Input and host send remain independent.

Verify edited send, Undo, rejection versus dismissal, duplicate/conflicting IDs, app/user/grant isolation, expiry, clearing during generation and late delivery. Compare feedback on/off using the same input/model configuration and fresh request IDs. Record the injected revision, human acceptance, edited submission and downstream results separately. Fixture comparisons prove wiring; quality uplift requires held-out or controlled live customer evaluation.
