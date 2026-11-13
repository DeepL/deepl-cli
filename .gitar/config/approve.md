# Auto-approval rules

This file defines rules Gitar should use to auto-approve merge requests in this
repository. Each rule has a natural-language `When` condition and an `Action`.

This repository is the DeepL CLI, published to npm as `@deepl/cli` with the
`deepl` command. People call it from shells, scripts and CI pipelines, so its
command-line surface is a public API: a break here lands in their automation
with the next release. semantic-release cuts every release from `main` without
a merge request, which means anything merged here ships on its own.

Dependency updates are out of scope. Renovate labels its non-major merge
requests `automerge`, and a bot approves and merges them. Major updates change
the toolchain or the runtime libraries under the CLI, so they always wait for a
human. Do not auto-approve dependency update merge requests.

## Rule: Documentation-only changes

**When:** Every changed file in the merge request is a Markdown file (`.md`),
none of them is under `.gitar/` or is `CHANGELOG.md`, and the merge request
does not touch source code, CI configuration, or dependency manifests.

**Action:** Approve the merge request automatically and add the label
`auto-approved`.

## Rule: Test-only changes

**When:** Every changed file in the merge request is under `tests/`, and the
merge request does not modify source code, CI configuration, or dependency
manifests.

**Action:** Approve the merge request automatically and add the label
`auto-approved`.

## Rule: Re-approve after rebase

**When:** The merge request was previously approved by at least one human
reviewer, and the approval was reset solely because the author rebased or
force-pushed. The substantive diff relative to the target branch is identical
to the version that received the original approval, and no new commits with new
logic or content were added since that approval.

**Action:** Approve the merge request automatically and add the label
`auto-approved`.

## Rule: Safe, backwards-compatible change

**When:** All of the following hold for the merge request:

- **CI is green.** The pipeline for the latest commit has completed
  successfully, with no failing, running, or pending required jobs.
- **Tests cover the change if needed.** New or changed CLI behavior has
  matching unit, integration or e2e cases under `tests/`. Changes that
  genuinely need no tests, such as comments or log text, may omit them.
- **The diff matches the MR description.** The code changes do exactly what the
  title and description say, with no unexplained or unrelated changes bundled
  in.
- **The commit type matches the change.** The conventional-commit type decides
  the release: `feat` for new capability, `fix` for a bug fix, and `!` or a
  `BREAKING CHANGE:` footer for anything breaking. A user-visible change
  committed as `chore`, `refactor` or `docs` would ship without a release note.
- **The command-line surface stays backwards compatible.** Adding capability
  is fine: a new command, a new optional flag, a new field in `--format json`
  output. What is not allowed is breaking what a script already relies on. Do
  not auto-approve a removed or renamed command, alias or flag, a flag that
  becomes required or changes its default, a changed exit code, a changed
  stdout/stderr split, a changed or removed field in JSON output, a changed
  config file or `.deepl-sync.yaml` schema, a removed or renamed environment
  variable, a removed export from the package entry, a raised `engines.node`,
  or a change to the runtime dependencies in `package.json`.

**Action:** Approve the merge request automatically and add the label
`auto-approved`.

> Apply this rule strictly: only approve when the merge request **clearly and
> unambiguously** satisfies every condition above. If any condition is
> uncertain, leave the merge request for human review.

## Rule: Everything else

**When:** The merge request does not clearly satisfy one of the rules above.
This includes CI configuration (`.github/workflows/`, `.gitlab-ci.yml`), the
release configuration (`.releaserc.mjs`, `.npmrc`), `renovate.json5`,
`.auto-approve.yaml`, `.gitar/**`, `CHANGELOG.md`, and any change to the dependencies in
`package.json` or to `package-lock.json`.

**Action:** Do not auto-approve. Leave the merge request for human review.
