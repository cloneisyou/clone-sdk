# Data and service boundaries

The SDK is free under the MIT license. Clone's hosted prediction API is a separate service. Hosted PAYG billing is available through the developer console with explicit company consent. See [pricing and billing](billing.md) and the current [service catalog](https://clone.is/api-platform/pricing). Confirm application-specific retention commitments and any SLA with Clone. This repository is not a service-level agreement. See Clone's [privacy policy](https://clone.is/privacy) and [terms](https://clone.is/terms), and confirm application-specific service commitments through [contact@clone.is](mailto:contact@clone.is).

## What is sent

The browser sends the current draft, recent conversation, context revisions, optional preferences and explicitly selected artifacts to your authenticated backend. Your backend supplies the user ID and calls Clone with its server-only app key. Video/audio preparation includes the original binary in `artifact.media`; prediction therefore uploads that original, including audio. Slide binaries are not sent. The API decodes original video/audio server-side and uses OpenAI for image/frame review, actual audio analysis and the following artifact-conditioned prediction. Only the server-side `OPENAI_API_KEY` is required for this path; it never uses Gemini. OpenAI receives timestamped image pixels and normalized mono 16kHz PCM WAV windows, not a native video container. Response storage is disabled and no provider Files uploads are used. Provider retention terms still apply. Raw media stays outside textual prompts, persisted turns and the usage ledger.

Exact hashes and timestamps in `media_review`, plus `artifact_review.sources` for native inputs, bind results to the supplied evidence. Old servers or missing/mismatched receipts fail explicitly. These receipts prove input acknowledgment. Sampling, semantic correctness and actual player playback are separate coverage claims. The service bounds active artifact reviews and may reuse a successful review for five minutes within the authenticated owner and unchanged source, contract, preferences and reviewer model. Cache hits report zero new reviewer tokens and `cache_hit: true`.

With [Connect Clone](https://clone.is/docs/personalization), the user signs in and explicitly chooses which synced sources to share with this app. The SDK does not read or upload local Clone files. Save the approved connection per app and product user. Approval for one app gives another app no access. Source changes may require renewed consent. On `context_changed_reconnect`, clear the candidate and invite the user to review the changed sources.

Where the server supports it, Connect Clone can also let users preview eligible corrections from other connected apps they opted into. Users choose which corrections to approve for this app. Your app cannot browse another app's feedback. No correction is shared across apps by default.

With `connection_id` omitted or null the service uses product context and any eligible feedback in that product-only scope. It does not discover the user's Clone identity or read their Clone profile. Supply current permitted preferences on each request. Keep the conversation you send as prediction context distinct from the optional collection of edited submission text as feedback.

## Cancellation and accounting

Keep each request ID stable when recovering an unknown transport outcome. The API can reject reuse with a different payload. New IDs may create new chargeable work. Acceptance/presentation events are separate from generation and do not indicate that a user sent a message.

Aborting a client request prevents the SDK from inserting a late result. It does not guarantee that the service avoided work or reversed a charge already settled. Your backend should forward cancellation and use the service's cancellation endpoint where appropriate. Check service usage receipts for accounting.

On logout or account switch, disable prediction and clear the displayed candidate, connection and attribution before binding the next authenticated host session. On Clone disconnect, clear the old candidate and connection; subsequent new requests can continue with product context. An explicitly invalid or revoked connection still fails, with no automatic fallback or duplicate billed request. Revocation cannot retract text the user has already copied or sent. Avoid logging drafts, context, keys, connection flow secrets, callback query strings, or completion text.

## Test boundaries

The demo returns deterministic synthetic suggestions. It proves UI mechanics only. Keep provisioned sandbox API behavior, consent/revocation, application authentication and browser/editor checks separate from fixture tests. Complete automated integration with available evidence; do not require additional human real-use sessions or manual QA. If app issuance is unavailable, report API verification as pending. Missing Clone consent affects only optional personalization verification; basic API predictions need no Clone end-user account. Native OS IME and human usefulness remain unverified without evidence specific to them. Do not present fixture success as evidence of suggestion quality or customer adoption. See [the agent entry point](start.md) for the bounded verification and onboarding workflow.

## Feedback retention

Explicit evaluations and opted-in edited successful submissions are encrypted, scoped to the app/user/connection grant, capped at 50 records per user and retained for 30 days. They can influence subsequent new predictions as bounded evidence. Behavior receipts remain content-free; task outcomes are host reports. Clearing removes memory and fences off late old-request events, in-flight results and replay. No shared model-weight training is performed. See [feedback](feedback.md).
