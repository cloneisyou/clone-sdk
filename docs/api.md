# Direct HTTPS API

For a personalized integration, follow the [connection flow](https://clone.is/docs/personalization), then make predictions and return the user's decisions. The [integration guide](https://clone.is/docs) covers SDK setup. The [API reference](https://clone.is/docs/api-reference) covers the same flow over HTTPS.

## Authentication and base URL

Base URL: `https://api.clone.is`. Send `Authorization: Bearer <app key>` from your backend. Never embed the key in browser or mobile bundles. [Download the OpenAPI contract](https://clone.is/api-platform/openapi.json) for exact field types and response schemas.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | `/v1/predictions` | Complete a draft or predict the next prompt |
| POST | `/v1/predictions/{request_id}/cancel` | Cancel pending work for the authenticated subject |
| POST | `/v1/prediction-events` | Record presentation, acceptance, edit, dismissal, rejection, evaluation, successful submission or observed outcome |
| POST | `/v1/prediction-feedback/clear` | Clear the authenticated product user's feedback memory |
| GET | `/v1/usage` | App usage, billing model, remaining sandbox allowance and configured hard limit |
| POST | `/v1/connections` | Start optional user-authorized personalization |
| POST | `/v1/connections/exchange` | Exchange the one-time callback with PKCE and the same subject |
| POST | `/v1/connections/{connection_id}/revoke` | Revoke only this app/user connection |

App keys do not manage company billing or grant access to arbitrary Clone accounts. The owner-only `/v1/developer/apps` API uses a verified owner session or account management token. Use the [developer management reference](https://github.com/cloneisyou/clone-sdk/blob/main/docs/developer-apps.md).

## Bind a connection to your user

1. Register the exact callback URL. When a signed-in user chooses Connect Clone, start a PKCE flow with the subject from your product session. Keep the verifier, state and request ID in that session. Send only the authorization URL to the browser.
2. Let the user approve the sources shared with this app. On callback verify the current session, state and request ID, then exchange the one-time code with the original verifier, subject and redirect URI. Consume the pending flow once.
3. Store the exchange result under this app and product user. For each prediction compare the browser's connection ID with that binding and use the saved ID. Without a connection, omit the field or send null. A failed lookup or revoked connection must never trigger a silent retry in a different mode.
4. On disconnect clear local candidates and pending feedback, revoke the saved connection and remove it after confirmation. Clearing [feedback memory](feedback.md#server-memory-and-forgetting) is a separate action.

## Prediction fields

| Field | Meaning |
| --- | --- |
| `request_id` | Stable identifier for one request and any replay of that exact body |
| `user_id` | Subject derived from your backend's authenticated session |
| `session_id` | Stable customer thread or workspace conversation |
| `mode` | `next_prompt` with empty draft, or `complete_draft` with nonempty draft |
| `draft` | `text` up to 8,000 characters and monotonic `revision` |
| `context_revision` | Change when relevant conversation, artifact, preferences or selection changes |
| `messages` | Up to 30 recent turns, each up to 8,000 characters; preserve `role` and `origin` |
| `artifact` | Optional `image`, `video`, `slides` or `other` with identity, summary, `images`, original `media`, and explicit `criteria` |
| `user_preferences` | Optional product-owned preferences, up to 4,000 characters |
| `connection_id` | Omit or null for product context; otherwise an explicitly authorized connection |
| `language` | Requested output language, default `auto` |

Large context is subject to token-budget validation. Do not erase the user's latest correction to fit the envelope. See the schema for exact limits.

## Responses and idempotency

The result echoes request/session/draft/context/connection identity. `usage.prediction_units` is 0 or 1. Acceptance is valid only until `expires_at`; a retained replay receipt does not extend it. Result recovery lasts up to one hour. It can end earlier if the user revokes access, clears the feedback used for the result or its evidence expires. Never transform a timed-out paid request into a new ID automatically.

Check the stored `grant_revision` as well as `connection_id` before using a connected response. A connected `profile_revision` is an opaque, nonempty value that may change within the same grant. Product-only responses use `connection_id: null`, `grant_revision: 0` and `profile_revision: ""`. On `409 context_changed_reconnect`, discard the candidate and invite the user to review changed sources.

`409 prediction_in_progress` means the original ID is pending; `409 idempotency_conflict` means its body or subject changed. `410 prediction_replay_expired` ends result recovery. Terminal failed or canceled IDs do not execute again. [Error and outage behavior](https://clone.is/docs/reliability).

## Observation events

Send `{ "event_id": "event-001", "request_id": "first-prediction-001", "user_id": "your-authenticated-user", "kind": "presented" }` to `/v1/prediction-events`. Kinds are `presented`, `accepted`, `edited`, `dismissed`, `submitted`, `rejected`, `feedback`, `outcome`. Keep the same event ID/body on retries. Ordinary observations contain no prompt text. Optional evaluation guidance and edited submitted text require explicit content opt-in; see [feedback](feedback.md). Events do not change billing.

Keep one `request_id` across the interaction and assign a new `event_id` to each distinct observation. A typical sequence is `presented` → `accepted` → `edited` → `submitted` → `outcome`. Skip any step you did not observe. Use `dismissed` for hiding a suggestion and `rejected` for an explicit negative choice. Record `submitted` only after your host accepts the send, with `submission_origin` set to `accepted_prediction` or `edited_prediction`. Report `outcome` as `succeeded` or `failed` only once the downstream task reaches an observed result. Automatic Clone mode prompts have message origin `agent` and count separately.

## Python, without the SDK

```python
import json, os, urllib.request

with open("prediction.json", encoding="utf-8") as source:
    payload = json.load(source)
request = urllib.request.Request(
    "https://api.clone.is/v1/predictions",
    data=json.dumps(payload).encode(),
    headers={"Authorization": "Bearer " + os.environ["CLONE_APP_KEY"],
             "Content-Type": "application/json"},
    method="POST",
)
with urllib.request.urlopen(request, timeout=15) as response:
    result = json.load(response)
# Validate identity and expiry before presenting result["completion"].
```

Use your host's cancellation and concurrency limits in production. The API returns predictions; your application owns agent execution and permissions.
