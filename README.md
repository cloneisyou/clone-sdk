# Clone SDK

Add personalized next-prompt suggestions and Tab completion to your existing composer. A user can connect their Clone account once, choose what to share with your app, then see suggestions informed by those choices and the current conversation. **Tab inserts a suggestion. Your app controls Send.**

[Integration guide](https://clone.is/docs) · [Connect a user](https://clone.is/docs/personalization) · [API reference](https://clone.is/docs/api-reference) · [Feedback events](https://clone.is/docs/api-reference#observation-events)

## Recommended integration

1. **Connect the user.** Offer Connect Clone in your app. Start the login flow on your authenticated backend. The user reviews the synced context they want to share, such as preferences or a Goal. Save the exchanged connection for that app and product user.
2. **Predict in context.** Reuse the saved connection on later requests. Send the current draft, recent conversation and selected artifact through your backend. Verify the connection, thread and revisions before displaying a suggestion. Keep typing, Undo and manual sending available throughout.
3. **Return the user's decision.** Record acceptance, edits, explicit rejection and dismissal separately. Report a submission only when your app accepts the send. Attach an outcome only when your app observes the task result. Sharing edited text requires separate opt-in.
4. **Give the user control.** Offer disconnect and clear-feedback actions. Feedback stays scoped to the app, user and connection grant. Connecting another app requires its own approval.

Users can also work with product context alone, including in a card-free sandbox. This path needs no Clone login or callback. [Implement the backend routes](docs/agent-integration.md#server-integration) and [connect the feedback tracker](docs/feedback.md).

## SDK features

SDK 0.8.1 displays a suggestion immediately by default. Set `presentation="typewriter"` for a cancellable display animation after the full JSON response arrives. See the [rendering contract](docs/agent-integration.md#suggestion-rendering-contract) before building a custom editor adapter.

SDK 0.8.1 prepares selected image, original video/audio and audio artifacts locally. An explicit prediction uploads those sources and returns an independent structured review before the suggested prompt. Matching SDK/API builds and provider configuration are required. See [media context and coverage](docs/context-mapping.md).

- **Headless controller** for custom editors.
- **React hook and textarea**, plus an optional assistant-ui adapter.
- **Server client** for account connection, prediction, feedback, revocation and usage.
- **Python server client**, with sync and async interfaces. See [Python installation and usage](https://github.com/cloneisyou/clone-sdk/blob/main/python/README.md).
- **Optional Clone mode**, explicitly started by the end user, with preview, Stop and bounded automatic sends. See [Clone mode](docs/clone-mode.md).
- **Direct HTTPS API** for any backend or custom interface. See [API integration](docs/api.md).
- **MIT licensed SDK.** The hosted prediction API is a separate service that requires a server-side app key. See [service boundaries](docs/data-and-service.md) and [billing](docs/billing.md).

## Quick start

Complete [production app and card setup](https://clone.is/developer/apps?setup=production) or choose the [free sandbox](https://clone.is/developer/apps?setup=sandbox) for card-free evaluation. Review pricing and authorize paid usage yourself. Card registration carries no fee. Save the one-time app key in your backend secret store before leaving the console.

<details>
<summary>Integrate with a coding agent</summary>

Open your product repository and give your coding agent this prompt.

```text
Read https://clone.is/docs and integrate Clone SDK into this product using the documented package versions and a lockfile. Use our existing composer, backend and authentication. Keep the app key server-side. Offer Connect Clone with user consent, bind the connection to the signed-in product user and support disconnect and clearing feedback. Keep product-only predictions available. Record acceptance, dismissal, edits, explicit evaluation or rejection, successful submission and observed task outcomes. Keep text collection, automatic sending and paid usage opt-in. Preserve typing, IME, Undo and manual sending during outages. Verify the integration and report live checks separately from fixtures.
```

</details>

### Install the SDK

Node **22.13+**, ESM. React integrations support **18 and 19**. The headless controller and server client do not require React.

```sh
npm install --save-exact @clone-ai/prompt-prediction@0.8.1
```

For a [Python backend](https://github.com/cloneisyou/clone-sdk/blob/main/python/README.md), install the server client with Python 3.11 or later.

```sh
python -m pip install clone-sdk==0.3.1
```

Use your project's package manager and commit its lockfile. Verified [GitHub release archives](docs/releases.md#download-and-install) remain available. Hosted API access requires a separate app key.

### Connect your composer

Read the current user's connection from your backend. While it is loading, keep the editor usable and disable predictions. Return `null` for a user working with product context alone.

```tsx
'use client';
import { useState } from 'react';
import { createPredictionTransport } from '@clone-ai/prompt-prediction';
import { TabCompletionInput } from '@clone-ai/prompt-prediction/react';

const transport = createPredictionTransport('/api/clone/predict');

type ComposerProps = {
  productUserId: string;
  threadId: string;
  contextRevision: string;
  connectionId: string | null | undefined; // undefined while checking the session
};

export function Composer(props: ComposerProps) {
  const scope = JSON.stringify([props.productUserId, props.threadId]);
  return <Draft key={scope} {...props} />;
}

function Draft({ threadId, contextRevision, connectionId }: ComposerProps) {
  const [value, setValue] = useState('');

  return (
    <TabCompletionInput
      aria-label="Instruction"
      value={value}
      enabled={connectionId !== undefined}
      onValueChange={setValue}
      transport={transport}
      context={{
        connection_id: connectionId ?? null,
        session_id: threadId,
        context_revision: contextRevision,
        language: 'auto',
        messages: [],
      }}
    />
  );
}
```

The key scopes the local draft to a product user and thread, including when two people use product context alone. If the host persists drafts, restore only the matching user's draft for that thread. The backend always derives the subject from its authenticated session.

The [server example for npm 0.8.1](docs/agent-integration.md#verify-the-session-on-every-prediction) checks the connection ID against the saved exchange before calling `clone.predict`. Keep the app key on the server, never in browser code or `VITE_*` / `NEXT_PUBLIC_*` variables. Pass your real conversation and advance `context_revision` when it changes. Wire the [feedback callbacks](docs/feedback.md) to your editor and existing send action.

For complete setup and verification, follow the [integration guide](docs/start.md).

## Try the demo

```sh
git clone https://github.com/cloneisyou/clone-sdk.git
cd clone-sdk
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

Open [localhost:4317](http://127.0.0.1:4317). Type, accept with Tab, edit, then send explicitly. Open **Feedback loop** to simulate a task result and inspect **Observation delivery**. Add `?assistant=1` to try assistant-ui. The default demo uses synthetic suggestions and sends nothing to Clone.

**Source checkout only, unreleased.** The demo uses `predictForSession` and `FeedbackTracker.prepareSubmission`. The Python source also includes `predict_for_session`. For npm 0.8.1 and PyPI 0.3.1, use the examples in the [server guide](docs/agent-integration.md#verify-the-session-on-every-prediction), [feedback guide](docs/feedback.md) and [Python guide](https://github.com/cloneisyou/clone-sdk/blob/main/python/README.md).

For a connected proxy, outage testing and private measurements, follow [pilot validation](docs/pilot-validation.md). Synthetic checks, real model calls and customer acceptance are separate evidence.

## Choose an entry point

| Import | Use it for |
| --- | --- |
| `@clone-ai/prompt-prediction` | Controller, browser transport, errors and public types |
| `@clone-ai/prompt-prediction/react` | `useTabCompletion` or `TabCompletionInput` |
| `@clone-ai/prompt-prediction/assistant-ui` | `CloneComposerInput` inside an existing assistant-ui composer |
| `@clone-ai/prompt-prediction/server` | `CloneClient` and optional PKCE connection flow |

The React input uses a native textarea. Rich-text editors need an insertion and Undo adapter around the controller. The assistant-ui adapter targets `@assistant-ui/react@0.15.21` and uses its `unstable_useComposerInput` hook; verify compatibility before upgrading it.

## Develop

```sh
pnpm check
pnpm exec playwright install chromium
pnpm test:browser
pnpm test:package
```

Package tests install the actual archive into React 18 and 19 consumers and verify build, Tab insertion, Undo, explicit send and context changes. These checks do not establish suggestion quality, native OS IME behavior or acceptance in your application.

See [Contributing](CONTRIBUTING.md) for the repository layout and validation commands, [context mapping](docs/context-mapping.md) for request design, [reliability](docs/reliability.md) for outage handling and limits, and [Releases](docs/releases.md) for distribution.

[Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)

## Feedback loop

SDK 0.8.1 can return explicit rejection, evaluations, edited successful submissions and host-observed outcomes to the API. Wire the packaged tracker to your host send and authenticated proxy. Text collection is off by default. See [feedback integration](docs/feedback.md) for scoped memory, delivery, expiry and clearing. These features require the API feedback deployment; event collection alone is not model learning.

## About Clone

Clone SDK is built by [Clone](https://clone.is). For a dedicated AI coding agent interface with Clone Mode built in across Claude Code, Codex, and Gemini, see **[Clone Code](https://clone.is/code)**.
