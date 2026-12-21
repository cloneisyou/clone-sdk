# Clone Python SDK

Connect a user's Clone account to your product, reuse their approved context for
predictions and report what they chose to send. Both synchronous and asynchronous
clients run on your backend. The JavaScript SDK supplies the composer UI and your
product controls Send.

[Integration guide](https://clone.is/docs) · [Connect a user](https://clone.is/docs/personalization) · [API reference](https://clone.is/docs/api-reference)

## Install

Python 3.11+. Install `clone-sdk` from [PyPI](https://pypi.org/project/clone-sdk/).

```sh
python -m pip install clone-sdk==0.3.1
```

## Connect a signed-in user

Register an exact callback URL. On your backend use a stable subject from
your authenticated product session. Keep the app key and PKCE verifier on the
server. Each app needs its own approval for the selected sources.

1. Call `started, flow = client.connect(user_id, redirect_uri)`. Store the
   short-lived flow in that user's server session. Redirect the browser to
   `started.authorize_url` so the user can choose what to share.
2. In the callback, atomically consume the unexpired flow in the same session.
   Call `saved = client.exchange(flow, callback, user_id)` with the callback
   query mapping. The state, request ID and authenticated subject must match.
3. Persist `saved.model_dump()` by app and user. Restore it with
   `Connection.model_validate(record)`. Return just the current connection ID
   to the composer. Do not log callback queries or put flows in browser storage.

This backend function works with **PyPI 0.3.1**. Pass the stored connection for
the authenticated user. Use `None` only for deliberate product-only predictions.
A failed storage lookup should stop prediction.

```python
from clone_sdk import CloneClient, CloneError, Connection


def predict_for_user(client: CloneClient, user_id: str, saved: Connection | None, body: dict):
    if saved is not None and (not saved.connection_id or not saved.profile_revision or saved.grant_revision < 1):
        raise CloneError("invalid_connection", 400)
    connection_id = saved.connection_id if saved else None
    grant = saved.grant_revision if saved else 0
    if body.get("connection_id") != connection_id:
        raise CloneError("connection_mismatch", 403)
    result = client.predict(user_id, {**body, "connection_id": connection_id})
    if result.grant_revision != grant or bool(result.profile_revision) != bool(saved):
        raise CloneError("response_identity_mismatch", 502)
    return result
```

Check that the signed-in user and saved grant are still current before displaying
a result. Treat `profile_revision` as opaque. A new nonempty value alone does
not require login. On `409 context_changed_reconnect`, discard the candidate and
let the user review the changed sources. Never retry a failed connected request
as a product-only prediction. On disconnect clear pending UI and feedback,
call `client.revoke(user_id, saved.connection_id)` and remove the stored connection
after confirmation.

**Source checkout only, unreleased.** The equivalent call in this checkout is
`client.predict_for_session(user_id, saved, body)` or
`await client.predict_for_session(user_id, saved, body)` with `AsyncCloneClient`.
The helper checks the server binding, response identity and grant. Your backend
still provides authentication, durable storage and revocation.

## Product-only example

To try the API with a sandbox app key and no end-user Clone login, run this
server-side example. A successful prediction uses sandbox allowance.

```python
import os
from uuid import uuid4

from clone_sdk import CloneClient

with CloneClient(os.environ["CLONE_APP_KEY"]) as client:
    result = client.predict(
        "subject-from-your-authenticated-session",
        {
            "request_id": str(uuid4()),
            "session_id": "conversation-001",
            "context_revision": "1",
            "mode": "next_prompt",
            "draft": {"text": "", "revision": 0},
            "messages": [{"role": "user", "content": "Draft a product announcement.", "origin": "human"}],
            "language": "en",
        },
    )
    print(result.status)
```

## Media context

For selected local artifacts, `image_artifact(path, id="draft", revision="1")` prepares a bounded JPEG/PNG.
Python SDK 0.3.1 supports original video/audio review with the matching API deployment.
Install `clone-sdk[media]==0.3.1` from PyPI and call
`video_artifact(path, id="draft", revision="1")` to prepare the original video/audio and four preview frames, or `audio_artifact(...)` for a selected audio file.
Pass the returned dictionary as the prediction request's `artifact`.
Preparation is local; the subsequent explicit prediction uploads selected pixels and original media.
Both clients reject a media result unless its receipts match the supplied pixels and timestamps.
This requires matching API deployment and image/audiovisual provider configuration.
The separate reviewer returns `artifact_review` with findings, time intervals and coverage before prompt prediction. The server uses OpenAI only, with timestamped video frames (up to 48 uniform frames plus detected changes and an end frame), bounded 5fps reinspection, and actual normalized WAV audio (up to 240 seconds per original). Partial extraction cannot produce approval. Actual player playback and every-frame understanding remain separate evidence. Add `artifact["criteria"]` entries with explicit IDs and text; preferences remain optional taste guidance. See [context mappings](../docs/context-mapping.md).

## Request handling

For FastAPI or other async servers, use `async with AsyncCloneClient(...)` and
`await client.predict(...)`. Reuse a client for the application's lifetime and
close it during shutdown. Media predictions automatically use a 180-second budget. For ordinary requests the async client enforces a total 15-second deadline,
including body reads. The sync client uses 15-second per-I/O timeouts and checks
the elapsed budget between response chunks. Both bound concurrency to 16 by
default, reject saturation without queuing, limit response bodies to 1 MiB, and
never automatically retry potentially billable work. Override `timeout` up to
30 seconds and `max_concurrent_requests` up to 1,000 after measuring your load.

Derive `user_id` from your server session; the client overwrites an untrusted
body's `user_id`. Keep the app key exclusively on your backend. HTTPS is required
except loopback development. Redirects are not followed. Client errors expose
only a safe `code`, HTTP `status` and numeric `retry_after`, never response text.

Keep the same request ID and exact body when reconciling an unknown result.
Hide failed predictions and keep your editor and manual send path independent.
Response identity is checked; the host still owns expiry, rendering, Tab/Undo,
session changes and successful-send acknowledgments.

## Return the user's decisions

Use the same signed-in subject and prediction request ID throughout the interaction.
Pass `presented`, `accepted`, `edited` and `dismissed` from the composer. Reserve
`rejected` for an explicit choice and `feedback` for a rating or guidance. After
your host accepts an assisted send, report the origin. Send a separate `outcome`
only when you observe a downstream task succeed or fail.

```python
def record_edited_send(client, subject, request_id, event_id):
    return client.record_event(subject, {
        "event_id": event_id,
        "request_id": request_id,
        "kind": "submitted",
        "submission_origin": "edited_prediction",
    })


def record_task_result(client, subject, request_id, event_id, result):
    if result in ("succeeded", "failed"):
        return client.record_event(subject, {
            "event_id": event_id,
            "request_id": request_id,
            "kind": "outcome",
            "outcome": result,
        })
```

Assign each observation its own event ID and preserve it with the same body on
delivery retries. Behavior receipts and outcomes contain no prompt text and do
not change billing. Explicit evaluations can supply a reason; guidance and edited
successful submissions require `content_opt_in=True` before sending text. Feedback
memory is encrypted, scoped by app, user and connection grant, and expires after 30 days. Call
`client.clear_feedback(subject)` to clear it. See
[feedback](https://clone.is/docs/api-reference#observation-events) for event fields and clearing semantics.
Read the [public API](https://clone.is/docs/api-reference),
[billing](https://clone.is/docs/billing) and
[reliability](https://clone.is/docs/reliability) contracts before production use.

Development: `uv sync`, `uv run pytest`, `uv run ruff check .`, `uv build` and
`uv run twine check dist/*`. All ordinary tests use local or mocked transports;
they do not establish model quality or customer adoption.
