# Claude Code Project Configuration

## Project Overview

DeepL CLI is a command-line interface for the DeepL API that integrates translation, writing enhancement (DeepL Write API), and developer workflow automation.

### Current Status

- **Version**: see `package.json` (the single source of truth; `src/version.ts` reads it at runtime)
- **Tests**: see `npm test` output (target: all green; coverage thresholds enforced by jest config)
- **Test mix**: ~80% unit, ~20% integration/e2e, plus a small fast-check property suite in `tests/property/`

### Architecture

```
CLI Commands (translate, write, voice, sync, watch, glossary, tm, …)
           ↓
Service Layer (Translation, Write, Voice, VoiceStreamSession, Batch, Watch,
               Glossary, TranslationMemory, StyleRules, Admin, Document,
               FileTranslation, StructuredFileTranslation, GitHooks, Usage,
               Detect, Languages)
           ↓                         ↓
Sync Engine (src/sync —        Format Parsers (src/formats — 12 i18n formats)
  incl. TmsClient)
           ↓                         ↓
API Client (Translate, Write, Glossary, Document, Voice,
            StyleRules, Admin)
           ↓
Storage (node:sqlite Cache, Config) + Static Data (src/data — language registry)
```

### Repository

The canonical repository is DeepL's internal GitLab project (remote `origin`); work lands there through merge requests. github.com/DeepL/deepl-cli is an automated push mirror of it, so nobody pushes to GitHub directly. External contributions can arrive as GitHub pull requests; maintainers bring them into a GitLab merge request.

### Configuration

- **Config**: XDG default `~/.config/deepl-cli/config.json`, legacy `~/.deepl-cli/config.json`
- **Cache**: XDG default `~/.cache/deepl-cli/cache.db`, legacy `~/.deepl-cli/cache.db`
- **Path priority**: `DEEPL_CONFIG_DIR` > legacy `~/.deepl-cli/` > XDG env vars > XDG defaults
- **Environment Variables**:
  - `DEEPL_API_KEY` - API authentication
  - `DEEPL_CONFIG_DIR` - Override config and cache directory (used for test isolation)
  - `XDG_CONFIG_HOME` - Override XDG config base (default: `~/.config`)
  - `XDG_CACHE_HOME` - Override XDG cache base (default: `~/.cache`)
  - `NO_COLOR` - Disable colored output

### Key Project Files

- **CHANGELOG.md** - Release history, generated on release from conventional commits
- **docs/API.md** - Complete CLI command reference
- **docs/MIGRATION.md** - 1.x → 2.0.0 upgrade guide; update it with any breaking change
- **docs/SYNC.md** - Continuous-localization reference and `.deepl-sync.yaml` schema
- **docs/TROUBLESHOOTING.md** - Diagnostics for common failures
- **CONTRIBUTING.md** - Contributor workflow and PR checklist
- **SECURITY.md** - Supported versions and vulnerability reporting

## Development Philosophy

### Package Management

- Always use the latest versions of packages
- Never downgrade packages to avoid ESM/CommonJS issues
- If a package is ESM-only, refactor code to use dynamic imports or ESM

### Test-Driven Development

This project follows strict TDD:

1. **Red** - Write failing tests that define expected behavior
2. **Green** - Write minimal code to make tests pass
3. **Refactor** - Improve code quality while keeping tests green
4. **Commit** - Save progress after each cycle

Always write tests before implementation code. Test behavior, not implementation. Keep tests isolated.

## Versioning and Changelog

Releases are automatic. Every merge to `main` runs semantic-release (configured in `.releaserc.mjs`), which reads the conventional commits since the last tag, picks the version, writes `CHANGELOG.md`, commits `chore(release): X.Y.Z`, tags it, publishes `@deepl/cli` to npm, and creates the GitLab release. The push mirror carries the tag to GitHub, where `.github/workflows/release.yml` creates the GitHub Release from the release commit's body. A GitLab job after the release (`homebrew`, defined in `oss-ci-lib`) then points `Formula/deepl-cli.rb` in `DeepL/homebrew-tap` at the new npm tarball. Never edit the version in `package.json` or add `CHANGELOG.md` entries by hand.

The commit type decides the release, so choose it for what the change does to users:

- `feat:` → MINOR (listed under **Added**)
- `fix:` → PATCH (**Fixed**); `perf:` → PATCH (**Changed**)
- `!` after the type, or a `BREAKING CHANGE:` footer → MAJOR (listed under **⚠ BREAKING CHANGES**)
- A revert (`git revert`'s default `Revert "…"` message) → PATCH, with no changelog entry
- `docs:`, `ci:`, `build:`, `chore:`, `refactor:`, `test:`, `style:` → no release and no changelog entry

The commit subject becomes the changelog line, so write it for users. For a breaking change, the text of the `BREAKING CHANGE:` footer becomes the breaking-change note; the rest of the commit body is not published. Put anything a user must act on in that footer and in `docs/MIGRATION.md`. Attribution trailer lines (`🤖 Generated with [Claude Code]…`, `Co-authored-by:`) are filtered out of the notes.

### Before merging a releasing change

The merge ships the release, so these steps land with the change itself:

1. Refresh the bundled language lists when they drift: `npm run check:languages` reports which list is stale, `npm run generate:languages` rewrites them (needs `DEEPL_API_KEY` and a current build; rebuild after regenerating, since the generator reads the derivation out of `dist/`). Both come from `GET /v3/languages`: the translation snapshot (`resource=translate_text`) and the Write target list (`resource=write`). Neither list is a hard gate: a well-formed code absent from either defers to the API with a warning. What goes stale is `deepl languages` offline, the derived core/regional/extended tiers, and the "Bundled options:" list `write`/`correct` print in their errors
2. For a breaking change: cover it in `docs/MIGRATION.md`, and update the supported-versions table in `SECURITY.md` if it starts a new major
3. Review the tarball when the published surface changes: `npm pack --dry-run`. CI also packs, installs and imports the artifact
4. After the release, verify from a clean machine: `npm view @deepl/cli version` and `npx @deepl/cli@X.Y.Z --version`

## Code Style

- **Comment sparingly** - only when behavior is unclear
- **Type everything** - avoid `any`
- **Prefer explicit over implicit**
- **Follow existing patterns** in the codebase

### Naming Conventions

- **Files**: kebab-case (`translation-service.ts`)
- **Classes/Types/Interfaces**: PascalCase (`TranslationService`)
- **Functions/variables**: camelCase (`translateText`)
- **Constants**: UPPER_SNAKE_CASE (`MAX_CACHE_SIZE`)

### File Organization

```
src/
├── cli/              # CLI interface and commands
├── services/         # Business logic
├── sync/             # Continuous localization engine (scan, diff, translate, write, lock)
├── formats/          # i18n file format parsers (JSON, YAML, PO, XLIFF, Android XML, etc.)
├── api/              # DeepL API client
├── storage/          # Data persistence (node:sqlite cache, config)
├── data/             # Static data (language registry)
├── utils/            # Utility functions
└── types/            # Type definitions
```

## Testing

### Stack

- **Jest** + **ts-jest** - Test runner with TypeScript support
- **nock** - HTTP request mocking for API tests
- **fast-check** - Property-based tests (`tests/property/`)

### Test Types

All three are **required** for new features:

- **Unit tests** - Individual functions/classes in isolation, mock all dependencies. File: `tests/unit/<component>.test.ts`
- **Integration tests** - Component interactions with nock for HTTP mocking and `DEEPL_CONFIG_DIR` for isolation. File: `tests/integration/<component>.integration.test.ts`
- **E2E tests** - Complete CLI workflows, exit codes, stdin/stdout, error messages. File: `tests/e2e/<workflow>.e2e.test.ts`

### Test Structure

```typescript
describe('ComponentName', () => {
  describe('methodName', () => {
    it('should do something specific', () => {
      // Arrange → Act → Assert
    });
  });
});
```

### Required Scenarios for New Features

**Integration tests must cover:**
1. Happy path with valid inputs
2. API key validation
3. Argument validation
4. Error handling (403, 429, 503)
5. HTTP request structure (validated with nock)
6. Response parsing

**E2E tests must cover:**
1. Complete user workflows
2. Stdin/stdout piping
3. Exit codes (success = 0, errors > 0)
4. Error messages are clear and actionable
5. Flag combinations (valid and invalid)

### Mocking Strategy

- Unit tests: Jest mocks or nock for external APIs
- Integration tests: nock for HTTP, real implementations internally
- File system: real temporary directories (`fs.mkdtempSync` under `os.tmpdir()`)
- Test isolation: `DEEPL_CONFIG_DIR` env var pointing to temp directory

## Git Commit Guidelines

Use conventional commits:

```
<type>(<scope>): <description>

[optional body]
```

**Types**: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `ci`, `build`, `chore`, `style`, `revert`

- Make separate commits per logical change
- Group tests with the logic they test
- **Run `npm run lint` and `npm run type-check` before every commit**
- **Never silence a lint warning to get past the gate** — `lint` runs with `--max-warnings 0`, so a warning fails CI. Fix the cause; if a rule genuinely does not apply, scope a disable directive to the code it covers and say why

## Merge Request Guidelines

MR descriptions should include:

1. **Summary** - What changed and why (1-2 sentences)
2. **Changes Made** - Bullet points of specific changes
3. **Test Coverage** - What tests were added/modified
4. **Backward Compatibility** - Breaking changes or compatibility notes

## Pre-Commit Checklist

- [ ] All tests pass (`npm test`)
- [ ] Coverage thresholds hold (`npm run test:coverage`) — this is what CI runs, so a change that passes `npm test` can still fail the build
- [ ] Formatting is clean (`npm run format`) — the format-on-commit hook handles this if enabled; see CONTRIBUTING.md
- [ ] Linter passes (`npm run lint`) — warnings fail the build (`--max-warnings 0`)
- [ ] TypeScript compiles (`npm run type-check`)
- [ ] Unit, integration, and E2E tests written for new features
- [ ] HTTP mocking with nock for API interactions
- [ ] Test isolation using `DEEPL_CONFIG_DIR`
- [ ] Commit type matches the release it should cut (`feat`/`fix`/`!`); CHANGELOG.md is generated, never edited
- [ ] README.md updated if user-facing feature
- [ ] API.md updated if command/flag added
- [ ] Example script added to `examples/` for new features
- [ ] Commit messages follow conventional commits format

## Development Commands

```bash
npm test                    # Run all tests
npm run test:unit           # Unit tests only
npm run test:integration    # Integration tests only
npm run test:e2e            # E2E tests only
npm run test:coverage       # Tests with coverage report
npm run lint                # Lint code
npm run lint:fix            # Fix lint issues
npm run type-check          # TypeScript type checking
npm run format              # Check formatting (Prettier)
npm run format:fix          # Apply formatting
npm run check-deps          # Check src/ imports are declared dependencies
npm run audit               # npm audit of runtime dependencies
npm run build               # Build project
npm run dev                 # Run CLI locally
npm run check:languages     # Report stale bundled language lists
npm run generate:languages  # Regenerate them (needs DEEPL_API_KEY and a build)
npm run examples            # Run all example scripts
npm run examples:fast       # Run examples (skip slow ones)
```

## Documentation Maintenance

### API.md Accuracy

API.md must accurately reflect the implementation. When adding new flags or commands:

1. Verify the flag exists in source: `grep -rn -- "--flag-name" src/cli` (commands are registered in `src/cli/commands/register-*.ts` and `src/cli/commands/sync/`); `tests/unit/docs/documented-surface.test.ts` also fails on a documented `deepl …` invocation the CLI does not accept
2. Ensure synopsis matches commander.js definitions
3. Verify default values match code
4. Test documented examples against the actual CLI

### Example Scripts

New features should include an example script in `examples/`:

- Next free number (`examples/41-new-feature.sh`), executable (`chmod +x`)
- Include API key check, use `/tmp` for temp files, clean up on exit
- Add to `examples/run-all.sh` EXAMPLES array, inside its topic group
- Reference in `examples/README.md`

## Agent Teamwork Guidelines

When spawning multiple agents to work in parallel:

### Use git worktrees, not branches in a shared checkout

```bash
git worktree add /tmp/fix-watch fix/watch-infinite-loop
git worktree add /tmp/fix-write fix/write-bugs
```

### Partition work by file boundaries

Map each task to files it will touch. Ensure no two agents modify the same file. If two tasks touch the same file, assign them to the same agent.

### Merge strategy

1. Merge feature branches one at a time into main
2. Run the full test suite after all merges (`npm test`)
3. Delete feature branches after merge
