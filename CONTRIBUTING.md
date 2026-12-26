# Contributing

Use Node 22.13+ and pnpm 11.19.0. Run `pnpm install --frozen-lockfile` from this repository. The default demo and all CI tests use synthetic data and need no API credentials.

Run `pnpm lint` with Python 3 and Node before committing. Keep handwritten source free of comments and docstrings, including examples and tests. Put API contracts in the relevant guide, and capture behavior in tests. The generated OpenAPI types are checked by regeneration.

`pnpm lint` reads shell scripts, and the `run:` and `script:` blocks of workflows (`command:` and `entrypoint:` in compose files), in the language that runs them. A heredoc or a string is code when an interpreter receives it after its options (for example `python3 - <<'PY'`, `sh -c '…'` or `node -e '…'`), when `cat` or `tee` writes it to a file of a kind the check reads, or when `ssh` runs it on one host. It is data when it goes to `$GITHUB_STEP_SUMMARY`, `$GITHUB_OUTPUT`, `$GITHUB_ENV`, `$GITHUB_PATH`, `/dev/null` or a `.md`, `.json`, `.txt`, `.csv` or `.log` file, when `gh` or `jq` reads it, or when it is assigned to a variable. Any other body fails on a line that starts with `#` or `// `. A heredoc given to `:` or `true`, and a quoted string given to `:`, is a comment and fails on every line that is not blank. A double-quoted string that holds an expansion (`$` or a backtick) is code, as in `: "${FOO:=bar}"`. A step's shell comes from `shell:` or `defaults.run.shell`; without one, the block is read as bash, also on Windows runners.

Run the full checks before proposing a change.

```sh
pnpm generate:types
git diff --exit-code -- src/generated/api-types.ts
pnpm check
pnpm exec playwright install chromium
pnpm test:browser
pnpm test:package
pnpm check:public
```

For API contract changes, update `openapi.json` and regenerate the public types. Coordinate deployed service compatibility separately. Never copy an entire private service schema or implementation into this repository.

Keep existing composer submission behavior intact. Test candidate insertion, Undo, dismissal, focus traversal, stale results, account/context changes, and composition handling when relevant. Browser composition events do not substitute for testing a native input method.

Use synthetic examples. Do not submit credentials, private prompts, user conversations, customer names, internal links, screenshots of real accounts, or private repository history. Review your staged diff and author identity before pushing; public pull requests and workflow logs are public artifacts too. The automated checks are aids, not a complete disclosure review.

Contributions are provided under this repository's MIT license. Declare any imported third-party code and preserve its license notices. Runtime dependencies retain their own licenses; no third-party runtime source is vendored here.

This is the canonical SDK repository. Consume versioned npm packages or verified GitHub release archives in downstream applications. For local changes, build and pack this repository, then install the tarball in a consumer; do not maintain a second SDK source copy or add a Git submodule just to use the package.

## Repository layout

```text
src/                    SDK implementation and stable entry points
  generated/            Types generated from openapi.json
examples/react/         Runnable React and assistant-ui demo, loopback backend
scripts/                Build, package verification and example generator
  lib/                  Shared publication checks
tests/                  Unit tests for controller, HTTP and server boundaries
  browser/              Composer interaction tests
  scripts/              Build and publication regression tests
docs/                   Integration, account, data and release guides
.github/workflows/      Validation and opt-in release workflows
```

Keep the four package entry points stable. The controller owns prediction state; React owns native input interaction; HTTP decoding is shared by browser and server transports. Generated API types have one source of truth: `openapi.json`.

Errors that reach host UI or logs carry only a code and an HTTP status, plus `retry_after` in Python: `ClonePredictionError` in `src/http.ts` and `CloneError` in `python/src/clone_sdk/client.py`. The code is either a service code that matches `[a-z][a-z0-9_]{0,127}` or one of the SDK's own fixed codes, such as `network_error` or `request_timeout`. Never put response text, prompts or credentials into them; [the Python README](python/README.md#request-handling) states the same rule for users. `readResponse` catches only a JSON `SyntaxError`, which it treats as a missing body. It rethrows aborted or failed body reads.

The demo's loopback backend belongs under `examples/react`; it is not part of the runtime library. Build output is disposable and is cleaned before every build. The release manifest follows npm's actual file selection and checks each included file. `pnpm typecheck` also checks examples and test code. `pnpm test:scripts` checks cleanup and rejection of unintended package contents. Keep audit reports outside the repository.

After moving source modules, regenerate and test the packed consumer. Update example-generator import mappings whenever example imports change. Never edit generated types directly.

## Public documentation boundary

Document the SDK, public request/response contract, customer-visible behavior and data-use commitments. Keep the hosted service implementation out of this repository, including model choices, internal prompts, algorithms, storage design, infrastructure and operational procedures. Treat service-issued identifiers and revisions as opaque values. A required payment or consent disclosure must remain accurate.

Secret scanning does not establish that content is suitable for publication. `pnpm check:public` (`scripts/lib/public-boundary.mjs`) reports only the path and line of a match; never make it print the matched text, which can be the secret itself. Review prose, comments, generated files and the packed archive as well as code. Before making an existing repository public, review every branch and tag, Git history, pull requests, releases, Actions artifacts and logs. A clean latest commit does not sanitize those earlier records. Keep detailed audit findings in the private review location, not in public commits or release notes.
