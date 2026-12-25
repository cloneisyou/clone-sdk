# Releases

`cloneisyou/clone-sdk` is the canonical source. The SDK version is independent of Clone Desktop and the hosted API's schema version. Consumers install immutable package releases, not a Git submodule.

During 0.x, breaking public contract changes increment the minor version; compatible fixes increment the patch. Once 1.0 is reached, use SemVer major/minor/patch rules. The public contract includes exported types and documented behavior such as Tab insertion, events, cancellation, and submission ownership. Never overwrite a published version or move its tag.

## SDK 0.9.0 and Python 0.4.0

Use [`predictForSession`](agent-integration.md#verify-the-session-on-every-prediction) or [`predict_for_session`](https://github.com/cloneisyou/clone-sdk/blob/v0.9.0/python/README.md) to check a prediction against the signed-in user's saved connection. Both clients reject incomplete connection records. If you previously stored just an ID, save the complete, validated exchange result before enabling connected predictions. Request a new connection if the original grant is unavailable.

The JavaScript client also checks revocation, event and feedback deletion acknowledgements before returning success. Update any fixtures or proxies that omit these response fields. Use [`prepareSubmission`](feedback.md#delayed-sends) for asynchronous sends and `CloneComposerInput.onValueChange` to observe edits and insertions in assistant-ui.

## SDK 0.8.1 and Python 0.3.1

Prediction events accept optional `anchor` and `artifact_revision` identifiers. Media requests accept M4V and AVI MIME types, and the Python video helper reports them for the corresponding file extensions.

## SDK 0.8.0 and Python 0.3.0

Original image, video and audio artifacts use OpenAI review before next-prompt prediction. The source-bound report includes criterion findings, timestamp ranges, prepared input coverage and missing evidence. Four preview frames do not represent a complete video review. Media predictions have a 180-second default deadline.

## SDK 0.7.1 and Python 0.2.1

This patch publishes current npm/PyPI installation instructions, Python backend
integration, hosted billing availability and explicit feedback text consent.
Runtime exports and behavior are unchanged. Pin each package and commit its
lockfile before verifying it in your own composer.

## SDK 0.7.0

Version 0.7.0 publishes the JavaScript SDK as `@clone-ai/prompt-prediction` and updates its install and import paths. Runtime exports and prediction behavior are unchanged. Version 0.6.4 updated the packaged npm installation guides. Version 0.6.3 keeps pilot measurements tied to the original prediction source, including late observations after a fault changes. Version 0.6.2 added the packaged feedback tracker, explicit evaluations and outcomes, feedback revision and clearing. Content-free diagnostics and pilot validation from 0.5.0 remain available. Feedback memory requires the matching API deployment; see [feedback](feedback.md). Python client 0.2.0 is distributed separately as a wheel and source archive. Optional presentation and Clone mode from 0.4.0 remain available; instant suggestions and manual submission remain the defaults. The older 0.3.1 artifact does not contain these features. Keep the installed archive and lockfile pinned until the upgrade passes in your own composer. `npm run test:package` builds, checks and installs the actual archive into independent React 18 and 19 examples.

## Download and install

For [v0.9.0](https://github.com/cloneisyou/clone-sdk/releases/tag/v0.9.0), install the packages you need and commit the lockfile.

```sh
npm install --save-exact @clone-ai/prompt-prediction@0.9.0
# For a Python backend
python -m pip install clone-sdk==0.4.0
```

To install the JavaScript SDK from a checksum-verified GitHub archive, download its `.tgz` and `.sha256` into `vendor/clone-sdk`.

This repository is public; downloads require no GitHub credential:

```sh
mkdir -p vendor/clone-sdk
release_url=https://github.com/cloneisyou/clone-sdk/releases/download/v0.9.0
curl --fail --location "$release_url/clone-ai-prompt-prediction-0.9.0.tgz" \
  --output vendor/clone-sdk/clone-ai-prompt-prediction-0.9.0.tgz
curl --fail --location "$release_url/clone-ai-prompt-prediction-0.9.0.tgz.sha256" \
  --output vendor/clone-sdk/clone-ai-prompt-prediction-0.9.0.tgz.sha256
```

If GitHub reports restricted access, use an account with repository read access:

```sh
gh release download v0.9.0 --repo cloneisyou/clone-sdk \
  --pattern 'clone-ai-prompt-prediction-0.9.0.tgz*' --dir vendor/clone-sdk
```

Then verify and install with your existing package manager:

```sh
(cd vendor/clone-sdk && shasum -a 256 -c clone-ai-prompt-prediction-0.9.0.tgz.sha256)
npm install ./vendor/clone-sdk/clone-ai-prompt-prediction-0.9.0.tgz
```

On Linux, use `sha256sum -c` in place of `shasum -a 256 -c`. Commit the lockfile. Do not put access tokens in package URLs or lockfiles.

## Prepare a release

1. Update `package.json`, `CHANGELOG.md`, install examples and versioned download links. For a Python release, update `python/pyproject.toml`, `python/uv.lock` and `__version__` in `python/src/clone_sdk/__init__.py` together.
2. Generate types, run unit/browser/packaged consumer tests, and check dependencies.
3. Run `pnpm check:public` and review the full staged diff, author metadata, generated output, and tarball contents against the [public documentation boundary](../CONTRIBUTING.md#public-documentation-boundary). Secret scanning alone is insufficient. A visibility change also exposes earlier repository records; review all refs, pull requests, releases, Actions artifacts and logs before changing visibility. Never import private Git history into a new public repository.
4. Commit the SDK files, wait for CI, and create a matching `v<package version>` tag at that verified commit.
5. The release workflow repeats the checks and creates a GitHub prerelease with the installable `.tgz`, SHA-256 checksum, Python wheel and source distribution. It downloads the uploaded archive using repository authentication, verifies its checksum, and tests installation. Verify the anonymous download separately after a visibility change.

`npm pack` starts from a clean `dist` build, checks the actual package file selection for disclosure hazards, and creates `release-manifest.json`, which records hashes of distributed files. `scripts/release-manifest.mjs` already runs inside `prepack`, so it reads npm's file selection with `npm pack --dry-run --ignore-scripts`; without that flag it would start `prepack` again. The external tarball checksum covers the archive, including `package.json` and the manifest. Neither a hash nor the fixture tests prove suggestion quality.

## Registry publication

The former `@clone-ai/tab-completion` npm package has been unpublished. Its GitHub archives remain available; new integrations use `@clone-ai/prompt-prediction`. The registry workflow refuses to run while the repository is private.

Starting with 0.7.0, npm releases use `@clone-ai/prompt-prediction`. Publication requires a package-level trusted publisher for owner `cloneisyou`, repository `clone-sdk`, workflow `publish.yml` and environment `npm`, and `NPM_PUBLISH_ENABLED=true`. It allows direct `npm publish`. Distribution-tag management is not granted. Choose `next` (the default) for a preview or `latest` for a stable package when dispatching the workflow; the selected tag is assigned by publication itself. The manual workflow accepts an existing release tag and registry, repeats validation, compares all installed release content with the tested package, and uses OIDC instead of a stored npm token. See [npm's trusted publisher documentation](https://docs.npmjs.com/trusted-publishers/).

The published Python distribution is [`clone-sdk`](https://pypi.org/project/clone-sdk/). Its configured trusted publisher uses owner `cloneisyou`, repository `clone-sdk`, workflow `publish.yml` and environment `pypi`, with `PYPI_PUBLISH_ENABLED=true`. The PyPI job requires wheel and source bytes to match the release and verifies a fresh anonymous installation after publishing. See [PyPI publisher setup](https://docs.pypi.org/trusted-publishers/adding-a-publisher/).

Account creation, email verification, 2FA and publisher authority must be complete before dispatch. Do not put passwords, OTPs or registry tokens in source files or chat. Registry install commands are available only after the exact version is published and independently installed.

After a successful upload, wait for the exact version to appear in the registry before retrying verification. Never repeat an upload to work around a stale index. The npm attestation can appear after the package metadata. The workflow retries a missing endpoint (`E404`) and fails on an invalid signature.

## Build this checkout

For an unreleased checkout or local co-development, install dependencies with `pnpm install --frozen-lockfile` and pack the current source:

```sh
mkdir -p artifacts
npm pack --pack-destination artifacts
# In the consuming application, install the resulting versioned .tgz.
```

This local archive includes the current checkout, even when it still carries the existing package version. It is a test artifact, not a replacement for that published release. Assign a new version before publishing changes. Test the packaged application before updating downstream lockfiles. A dependency update does not migrate authentication, context storage, or server deployment.

## Release access and CI

For public releases, CI can use the anonymous download commands above. If repository access is restricted, use an authorized download or a verified archive delivered by your team.

If permitted by the customer's artifact policy, a checked-in, checksum-verified `.tgz` dependency makes CI independent of download credentials. Commit the archive, external checksum, package manifest and lockfile together. Refresh from a new immutable release using an authorized developer account. The canonical SDK source remains here; do not modify the archive or copy individual SDK implementation files.

If CI must fetch a restricted release directly, store a fine-grained token with read-only Contents access to this SDK repository as a CI secret and expose it only as `GH_TOKEN` to the download step. A consuming repository's default `GITHUB_TOKEN` is [limited to that repository](https://docs.github.com/en/actions/concepts/security/github_token) and cannot by itself read a different private repository. Do not copy a broad personal CLI token into CI. The SDK's own release workflow uses its same-repository `GITHUB_TOKEN` and needs no additional token.

The MIT license remains unchanged. Old release versions and tags stay immutable. Changing visibility does not publish the package to npm or activate hosted billing.
