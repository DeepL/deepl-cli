# DeepL Sync -- Continuous Localization Engine

> Scan, translate, and sync i18n files from the command line.

## Table of Contents

- [Overview](#overview)
- [Quick Start](#quick-start)
- [How It Works](#how-it-works)
- [Supported File Formats](#supported-file-formats)
- [Configuration](#configuration)
- [Commands](#commands)
- [Stability & deprecation](#stability--deprecation)
- [CI/CD Integration](#cicd-integration)
- [Troubleshooting](#troubleshooting)
- [Exit Codes](#exit-codes)
- [Further Reading](#further-reading)

## Overview

`deepl sync` is a continuous localization engine that keeps your project's translation files in sync with your source strings. It scans your project for i18n resource files, detects new and changed strings using a lockfile, sends only the delta to the DeepL API, and writes back properly formatted target files -- preserving indentation, comments, and format-specific conventions. This replaces the manual export/translate/import cycle with a single command that fits into both local development and CI/CD pipelines.

## Quick Start

### Prerequisites

- DeepL API key (`deepl init` or `DEEPL_API_KEY` env var)
- Project with i18n resource files (JSON, YAML, TOML, PO, Android XML, iOS Strings, ARB, XLIFF, Java Properties, Xcode String Catalog, or Laravel PHP arrays)

### First Sync in 30 Seconds

```bash
# 1. Initialize (auto-detects your project's i18n framework)
deepl sync init --source-locale en --target-locales de,fr --file-format json --path "locales/en.json"

# 2. Preview what would be translated
deepl sync --dry-run

# 3. Translate
deepl sync
```

## How It Works

1. **Scan** -- finds i18n files matching bucket patterns in `.deepl-sync.yaml`
2. **Diff** -- compares source strings against `.deepl-sync.lock` to find new/changed/deleted keys
3. **Translate** -- sends only new and changed strings to the DeepL API
4. **Write** -- reconstructs target files preserving format, indentation, and comments
5. **Lock** -- updates `.deepl-sync.lock` with translation hashes for incremental sync

The lockfile tracks content hashes for every source string. On subsequent runs, only strings whose hash has changed (or that are newly added) are sent to DeepL. Deleted keys are removed from target files. This makes sync fast and cost-efficient -- you only pay for what actually changed.

A key whose source value is an empty string is written to each target as an empty string without a request. It counts as translated, so it settles in the lockfile on the first run instead of being retried on every run. The same holds for an empty ICU plural branch such as `one {}` -- the branch stays empty and the rest of the message is translated normally.

All sync commands (`sync`, `sync push`, `sync pull`, `sync export`, `sync validate`) refuse to follow symbolic links when scanning `include` globs. A symlink matching a bucket pattern is silently skipped, preventing a hostile symlink (e.g., `locales/en.json` -> `/etc/passwd`) from exfiltrating files outside the project root to the TMS server or into an exported XLIFF.

Sync also refuses to read or write any path resolving into `.git/` or `.github/`, whether it arrives as an `include` match or as a resolved target path. Translating a file into `.github/workflows/` would turn a target-locale filename into CI workflow code whose body came from the translation endpoint, so a bucket rooted there fails with exit 6 rather than being silently skipped. The check compares segments relative to the project root, so a checkout that itself lives under a `.github` directory is unaffected.

### Concurrent sync

Only one `deepl sync` run is supported at a time per project directory. At startup, sync writes a `.deepl-sync.lock.pidfile` containing its PID; a second invocation that sees an existing pidfile whose PID is still alive exits with `ConfigError` (exit code 7). If the PID is dead (e.g., a previous run crashed), sync removes the stale pidfile with a warning and proceeds. The pidfile is deleted automatically on normal completion and on SIGINT/SIGTERM.

Three verdicts are possible for the PID a pidfile names, because `kill(pid, 0)` has three answers. A PID that is running holds the lock. A PID that does not exist is stale, and sync removes the pidfile with a warning and proceeds. A PID that exists but belongs to **another user** cannot be probed any further — and that is also what a PID recycled by an unrelated process looks like — so it is trusted only while the start time recorded in the pidfile keeps it plausible: a holder this user cannot signal whose recorded start is more than 24 hours old (or is not a readable date, or is impossibly far in the future) is treated as stale and reclaimed with a warning naming it. A holder that *is* running is never aged out, however old the lock: taking the lock from a live sync is the concurrent-writer hazard the lock exists to prevent.

For that last case — a lock you know is dead but the machine still reports as alive, typically a recycled PID belonging to you — pass `--break-lock`:

```bash
deepl sync --break-lock          # also on `sync pull` and `sync resolve`
```

It removes the pidfile whatever its holder looks like, prints the PID and start time it removed, and takes the lock. Removing `.deepl-sync.lock.pidfile` by hand does the same thing. Both are unsafe if that sync really is running: two concurrent runs write the same target files and then overwrite each other's lockfile. `--break-lock` applies to the run you pass it to only — a `--watch` session breaks the lock for its first pass and then arbitrates normally for the rest of the session.

Every command that writes `.deepl-sync.lock` takes the lock: `deepl sync`, `deepl sync pull` and `deepl sync resolve`, the last of these including `--dry-run`. A run reads the lockfile when it starts and writes its whole in-memory copy when it finishes, so anything written in between would be replaced. Read-only commands (`sync status`, `sync validate`, `sync audit`, `sync export`) do not take it.

If the lockfile changes on disk between a run's read and its write anyway — a hand edit, a `git merge` or another tool, none of which take the lock — the run says so and still writes what it recorded:

```
.deepl-sync.lock changed on disk since this run read it; overwriting it with what this run recorded.
Check the file into git before re-running if another tool or a merge wrote it.
```

It warns rather than refusing because by that point the target files are written and their translations billed; declining to record them would leave the next run to translate and bill all of them again.

### Two configurations writing one file

A rewrite emits exactly the keys its own configuration defines, so a target file has one owner. Two configurations can end up sharing one anyway when their project roots nest — a repository-level `.deepl-sync.yaml` and a package-level one whose `target_path_pattern` resolves into the same directory, or two config files in one directory used with `--sync-config`. Nothing about the process lock helps here: it is keyed on the project root, so nested configurations take different pidfiles, and even run strictly one after another they would delete each other's keys and re-translate them on every run — measured as a target alternating between the two key sets, at exit 0 throughout, with each run reporting success.

A run that is about to delete keys from a target now looks for another sync configuration that accounts for them. The evidence is the other `.deepl-sync.lock`: a configuration writes only inside its own project root, so one that also writes this file is rooted at one of the file's ancestor directories, and a match requires that its lockfile record those exact keys for the same locale. When it does, the file is left exactly as it stands:

- `deepl sync` fails that locale — nothing written, nothing billed for it, the keys recorded `failed` so the next run retries them — and the run ends with exit code 12.
- `deepl sync pull` skips that locale under the `shared_target` reason.

Both name the other lockfile, the shared keys and the remedy: give each configuration its own target file, or merge them into one. Keys someone added to a locale file by hand are unaffected — no lockfile accounts for them, so they are still pruned with the usual warning. If the lockfile named is left over from a configuration that no longer writes the file, remove it.


## Supported File Formats

| Format | Extensions | Used By |
|--------|-----------|---------|
| JSON (i18n) | `.json` | i18next, vue-i18n, next-intl, compiled react-intl messages |
| FormatJS (`formatjs`) | `.json` | react-intl / FormatJS (`formatjs extract` output) |
| YAML | `.yaml`, `.yml` | Rails, Hugo, Symfony |
| TOML | `.toml` | Go go-i18n |
| Gettext PO | `.po`, `.pot` | Django, WordPress, LinguiJS |
| Android XML | `.xml` | Android (`strings.xml`) |
| iOS Strings | `.strings` | iOS, macOS (`Localizable.strings`) |
| Xcode String Catalog | `.xcstrings` | iOS, macOS (`Localizable.xcstrings`) — multi-locale |
| ARB | `.arb` | Flutter, Dart |
| XLIFF | `.xlf`, `.xliff` | Angular, Xcode, enterprise CAT tools |
| Java Properties | `.properties` | Java, Spring (`ResourceBundle`) |
| Laravel PHP arrays | `.php` | Laravel (`lang/**/*.php`, `resources/lang/**/*.php`) |

All parsers preserve format-specific metadata:

- **JSON**: nested key structure, indentation style, trailing newlines. A top-level `$schema` (as inlang/Paraglide message files and editor schemas carry it) is never translated, whatever its value: it is written to every target byte-identical to the source and counted as skipped with reason `json_schema` — see [Keys that are never translated](#keys-that-are-never-translated)
- **FormatJS**: message ids, every descriptor field other than `defaultMessage` (`description`, source locations) copied from the source, indentation, trailing newlines
- **YAML**: comments, anchors, flow/block style
- **PO**: translator comments, flags, plural forms, msgctxt
- **Android XML**: `translatable="false"` attributes, comments, string-arrays, plurals
- **iOS Strings**: comments, ordering, escape sequences
- **Xcode String Catalog**: per-locale `stringUnit` state, comments, multi-locale structure
- **ARB**: `@key` metadata (description, placeholders, type)
- **XLIFF**: `<note>` elements, state attributes, translation units
- **TOML**: `#` comments, blank lines between sections, key order within a section, per-value quote style (double-quoted vs literal single-quoted), irregular whitespace around `=`, and every byte outside a replaced string literal round-trip verbatim via span-surgical reconstruct. Multi-line triple-quoted strings are passed through as-is (not translated).
- **Properties**: comments, Unicode escapes (`\uXXXX`), line continuations, separator style. A trailing backslash continues the line only when the run of backslashes ending it is odd, so a value ending in a literal `\` (written as `\\`) round-trips instead of swallowing the next entry.
- **Laravel PHP arrays**: PHPDoc/line/block comments, quote style (single vs double), trailing commas, irregular whitespace, and every byte outside a replaced string literal round-trip verbatim. Span-surgical reconstruct — the AST is used for string-literal offsets only, never reprinted. Allowlist rejects double-quoted interpolation (`"Hello $name"`), heredoc, nowdoc, and string concatenation; Laravel pipe-pluralization values (`|{n}` / `|[n,m]` / `|[n,*]`) are excluded from the translation batch and counted separately in `deepl sync status`.

### FormatJS extracted messages

`formatjs extract` (react-intl) writes one object per message id:

```json
{
  "checkout.pay": {
    "defaultMessage": "Pay {amount}",
    "description": "Button that submits the payment form"
  },
  "checkout.title": {
    "defaultMessage": "Checkout"
  }
}
```

Point a `formatjs` bucket at that file:

```yaml
buckets:
  formatjs:
    include:
      - "lang/en.json"
```

Only `defaultMessage` is translated. A `description` is never sent as text to translate: it is sent as that message's `context`, so the API can tell a "Save" button from a "Save" heading, and it is written to every target exactly as the source has it. The same goes for every other descriptor field, such as the source locations `--extract-source-location` adds. A description that is an object (FormatJS allows one) is sent as its JSON text. The targets keep the extraction shape (`lang/de.json` above), ready for `formatjs compile`.

Because the API applies `context` to every text in a request, messages with a description are translated one request per message (up to `sync.concurrency` at a time), and messages without one go in ordinary batches. `--batch` sends messages in plain batches without their descriptions (a run with exactly one message to translate still sends its description). A `context.overrides` entry for a message id replaces its description. Changing only a description does not re-translate the message, since the source hash covers `defaultMessage` alone; use `--force` to re-translate after rewording descriptions.

The bucket expects the default `formatjs extract` format (no `--format` formatter). A file in which any message lacks a string `defaultMessage` is refused with exit code 6, naming the message id, rather than being guessed at; use the `json` format for plain JSON message files.

**Projects with a `json` bucket over extraction output.** The `json` format translates every string it finds, descriptions included, and keeps doing so: it does not detect the shape, so a JSON file that merely contains a `defaultMessage` key is unaffected. When every entry of a file in a `json` bucket has the extraction shape, sync prints a one-line hint (once per bucket) suggesting the `formatjs` bucket. Renaming the bucket key from `json` to `formatjs` changes the lockfile keys from `checkout.pay.defaultMessage` / `checkout.pay.description` to `checkout.pay`, and then:

- until the next sync, `deepl sync --frozen` reports drift (the lockfile still holds the old keys) and writes nothing;
- the next `deepl sync` re-translates nothing: each target's existing `defaultMessage` translation is carried forward, the translated descriptions are replaced by the source descriptions, and the old keys leave the lockfile. `--frozen` passes again afterwards.

The sync engine also supports **multi-locale formats** where all locales are stored in a single file (e.g., Apple `.xcstrings`). For these formats, the engine automatically serializes locale writes to prevent race conditions and passes the locale to the parser so it can scope extract/reconstruct operations to the correct locale section.

### Control characters in a translation

No writer emits a raw C0 control byte. Tab, newline and carriage return are escaped or legally emitted as usual; every other byte below U+0020 is either escaped or refused, because written raw it would survive into git — where `git diff`, `cat`, `less` and CI log viewers render an ESC sequence as a live terminal command — and because two of the formats cannot read it back:

| Format | Behaviour |
|--------|-----------|
| JSON, YAML, ARB, Xcode String Catalog | Escaped by the underlying emitter |
| TOML | Escaped as `\uXXXX`; a literal (single-quoted) string is promoted to the double-quoted form, which is the only one with an escape. U+007F is escaped too — TOML rejects it raw |
| Java Properties | Escaped as `\uXXXX`, extending the existing rule for non-ASCII |
| iOS Strings | Escaped as `\UXXXX` |
| Gettext PO | `\r` escaped; anything else in C0 is refused, since the PO escape set cannot spell it |
| Android XML, XLIFF | Refused. XML 1.0 has no escape and no numeric character reference for these bytes, so the file would stop being well-formed and `aapt2` or a CAT tool would reject it |

A refusal is a `ValidationError` naming the resource or entry and the codepoint (`U+001B`) — never the byte itself, which prints as nothing.

### A string added after the first sync

The first sync has no target file, so the **source** file is the template every translation is written into, and every key has a slot. From the second run onwards the **target** file is the template -- that is how the translations it already holds survive -- and a key added to the source since has no slot in it. Every parser writes such an entry rather than dropping it, in the layout the target file already uses:

| Format | Where the new string is written |
|--------|---------------------------------|
| JSON, YAML, TOML, ARB, Xcode String Catalog, Gettext PO | Appended by the underlying emitter, at the detected indentation |
| Java Properties, iOS Strings | Appended as a line, keeping the file's trailing newline and leaving any dangling comment where it was |
| Laravel PHP | Spliced into the array that owns the key, matching the file's quote style, indentation, one-line-or-many layout and trailing-comma style. `array(...)` and `[...]` are both handled |
| Android XML | A `<string>`, or a whole `<plurals>` block, before `</resources>` |
| XLIFF | A `<trans-unit>` with `<source>` and `<target>` in 1.2, a `<unit><segment>` in 2.0, carrying the namespace prefix of the unit it is written beside |

Two cases are deliberately left out, because writing them would mean inventing structure the source file already defines: a new **`<string-array>` item** in Android XML, whose `name.index` key cannot be told apart from a plain resource whose name ends in a dot-integer; and a **Laravel PHP key whose parent array is absent** from the target file. Add the containing element to the target file once and the key is written on the next sync.

Whatever the reason a key does not land, the run says so rather than recording it as translated. Every key is read back out of the content just written before the lockfile is updated, so a key the file does not hold is recorded `failed`: the run warns naming the file, the locale and the key, reports `✗ es: 0/1 keys` and exits **12** (`PartialFailure`), `deepl sync status` counts it against the locale, and `deepl sync --frozen` exits **10**. The next sync retries it.

**A target file is also checked against what the lock file claims about it.** For every key the lock file records as `translated` against the current source text, `deepl sync status` and `deepl sync --frozen` open the locale's target file and check that the translation is in it. A key it does not hold is counted **`unwritten`** — a category of its own, distinct from `missing` (absent from the lock file, or recorded as a failed attempt) and `outdated` (recorded against an older source), and never counted as complete:

```
$ deepl sync status
Source: en (2 keys)

  es  [##########..........] 50%  (0 missing, 0 outdated, 1 unwritten)

1 key is recorded as translated in the lock file but is not in the target file
— es: locales/es.properties ("added"). Run `deepl sync` to translate it again.
```

`--frozen` treats it as drift and exits **10**; `deepl sync` does not return early on a project in that state, so the key is translated again and written. This catches a target file damaged by anything outside the CLI as well — a bad merge, a partial checkout, a hand deletion, a `git checkout` of an older locale file.

A target file that **cannot be read or cannot be parsed** also has all of its claimed keys counted `unwritten` — a file whose contents are unavailable cannot be shown to hold them — but it is reported as its own case, because neither half of the sentence above applies to it: nobody has been shown what it holds, and `deepl sync` refuses to rebuild it (see [A target file that cannot be read](#a-target-file-that-cannot-be-read)).

```
$ deepl sync status
Source: en (2 keys)

  es  [....................] 0%  (0 missing, 0 outdated, 2 unwritten)

2 keys are recorded as translated in the lock file for a target file that could
not be read — es: locales/es.json (JSON: 'menu.save' is the key of two different
strings. …). Fix the file: `deepl sync` will not overwrite it.
```

In `--format json` the locale's entry in `unwrittenByLocale` carries an extra `unusable` field holding that reason; an entry without the field is a file that was read and genuinely lacks the keys.

Two deliberate exemptions. A key whose **source value is empty** is never reported: an empty source can only produce an empty translation, and PO and XLIFF read an empty translation side as untranslated on purpose (see [Bilingual formats](#bilingual-formats-po-and-xliff)), so such a key is legitimately absent from a bilingual target. A key the lock file records as `failed`, or against an older source hash, is already reported as outdated and is not counted twice.

The cost is one read and parse of each target file per locale, and it is only paid where the answer would otherwise come from the lock file alone: `sync status`, `sync --frozen`, `sync --dry-run`, the `sync.max_characters` cost cap, and a `sync` run that has nothing else to do. A run with translating to do reads those files anyway. Measured on a 2.8 MiB XLIFF source with 20,316 keys across 6 locales (52 MiB of files): `sync status` 410 ms → 660 ms, `sync --frozen` 465 ms → 970 ms. A locale with no keys claimed by the lock file is not read at all, so a project mid-first-sync pays nothing.

Within one source file the answer is computed once and reused, so no command reads a target file twice for it. On a 20,000-key, 6-locale JSON project (2.83 MiB source, 17.3 MiB of target files) that took `sync --frozen` from 1.13 s to 0.79 s, because a healthy project made it ask twice — once for the drift check and again for the "nothing to do" check.

### A plural entry carried forward

A run rewrites a whole target file even when only one key changed — that is how the file stays consistent — so every entry the run is *not* translating is carried forward. For an entry with plural forms (gettext `msgstr[N]`, an Android `<plurals>` element's items) the forms the target file holds are kept exactly as they stand: on a sync triggered by a sibling key, when a re-translation was withheld by validation, and on `deepl sync pull`. Only translating the entry itself — its source text changed, or it is new to the locale — rewrites the forms.

A TMS export carries one string per key, which cannot fill a plural entry's forms, so `deepl sync pull` never applies an exported value to one: the key is reported under the `plural_entry` skip reason in the `(N skipped: …)` summary and in `--format json`, is not counted as pulled or replaced, and no lockfile entry is recorded for it. The entry stays exactly as the target file holds it; review plural strings in the local file, or empty the forms to have the next `deepl sync` translate them afresh.

### A target file that cannot be read

Every command that opens a locale's target file distinguishes three answers, and only the first two let it write:

| The file is | What follows |
| --- | --- |
| **not there** (`ENOENT`) | The locale has nothing yet. `sync` writes it from the source template; `pull` creates it. |
| **there and parseable** | Its translations are merged with the run's, so anything the run does not touch survives. |
| **there and unreadable** — any other errno (`EACCES`, `EISDIR`, `EIO`), or content the parser refuses | Nothing is translated, nothing is billed, and the file is not written. |

The third case matters because the lock file stores a hash of each source string and not the translated text, so a target file is the only copy of its locale's translations. Treating it as empty means re-translating and re-billing every key and then writing the result over that copy.

`deepl sync` therefore fails that locale for that file, before requesting any translation:

```
$ deepl sync --yes
Sync failed for locale "es" on "locales/en.json": target file locales/es.json is
on disk but could not be read (JSON: 'menu.save' is the key of two different
strings. …) — it holds the only copy of this locale's translations, so it was left
as it stands rather than rebuilt from the source. Fix it, then run `deepl sync`
again.
  ✗ es: 0/2 keys (locales/en.json)
Sync complete: 2 current (2 translations failed)
```

Exit **12** (`PartialFailure`), 0 characters billed, and the file is byte-identical. Other locales of the same file, and other files, are unaffected. A key the source has just gained is recorded `failed` rather than `translated`, so the next run retries it once the file is fixed. `deepl sync status` reports the file under its own sentence (see above) and `--frozen` exits 10.

`deepl sync --dry-run` says so before you get there, rather than leaving the exit 12 to the real run:

```
$ deepl sync --dry-run
es: target file locales/es.json is on disk but could not be read (JSON:
'menu.save' is the key of two different strings. …) — it holds the only copy of
this locale's translations, so a real run would leave it as it stands, translate
nothing for this locale and exit 12. It is left out of the estimate below. Fix it
before running `deepl sync`.
[dry-run] No translations performed.
```

The locale is left out of the character estimate because the run bills nothing for it. Dry run itself still exits **0** and writes nothing: it reports what a run would do rather than standing in for its exit code, which is what `--frozen` is for.

`deepl sync pull` skips the locale under the `unusable_target` skip reason — or `key_collision` when that is the cause, which has its own remediation (see below) — and leaves the file exactly as it stands. `deepl sync push` reports a file that is not there under `target_missing` and surfaces every other failure, since it only reads.

`deepl sync validate` reports the file as an error-severity issue under an `unusable_target` check and goes on to validate every other locale and file. A file nobody could read holds translations nobody validated, so skipping it with a warning would let the command exit 0 — CI green — over an unvalidated locale; the issue counts toward exit **8** like any other error. In `--format json` it appears in `issues` with the target path as its `key` and `file`, an empty `source`/`translation`, and the reason in its message; such a file's keys are not counted in `totalChecked` or `passed`, which keep meaning "pairs actually compared". A locale with no target file at all is still skipped silently — never having been synced is not a validation failure. `deepl sync audit` excludes the locale from the comparison and lists it under `missingTargets` at its normal exit code: audit is a report, not a gate.

The distinction is deliberately strict: an errno the CLI does not recognise refuses the file rather than admitting it. A file that is genuinely absent produces `ENOENT` and nothing else.

### Key separators and colliding keys

Every parser reduces a string's position in the file to a flat key, using a separator the format does not otherwise carry: PO joins `msgctxt` and `msgid` with U+0004, YAML joins path segments with U+0000, and JSON, Laravel PHP and Android XML join with `.`. A key component containing that separator makes two different strings share one key, and there is no correct way to write them back — one translation lands in the other's slot.

Such a file is **skipped with a warning naming the colliding key**, and the rest of the run continues at its normal exit code, the same way a file exceeding `limits.max_depth` is skipped. For PO and YAML the reserved byte is refused outright, and quoted back escaped (`\u0004`, `\u0000`) rather than printed, since it renders as nothing in a terminal or a diff. For the three `.`-separated formats the refusal triggers on two entries resolving to one key, which in those formats can only happen via the separator.

`.properties` and XLIFF are exempt: a literally repeated key is legal in both (`Properties.load` is last-wins), so a repeat there is not evidence of a collision.

On `deepl sync pull`, a **target** file whose keys collide is left exactly as it stands and reported under the `key_collision` skip reason. Pull does not fall back to rebuilding it from the source file, which would discard every local translation the TMS export does not carry.

### Keys that are never translated

Some values in a message file are not text to translate: a brand name, a URL, an internal comment such as `_comment`. A top-level `$schema` in a JSON file is always treated this way, with no configuration: it is a schema reference, absolute or relative, and is skipped with reason `json_schema`. A target or lockfile written before that rule may hold a translated `$schema`; `--frozen` reports the lockfile's entry for it as a deleted key (exit 10) until the next `deepl sync`, which writes the source value back into the target, drops the entry, and sends nothing to the API for it. List other keys per bucket under `exclude_keys`:

```yaml
buckets:
  json:
    include: ["locales/en.json"]
    exclude_keys:
      - "brand.*"
      - "_*"
      - "**.url"
```

Each entry is a glob matched against the whole key the parser reports. `.` separates levels (for YAML, whose parser joins levels with U+0000, `.` matches that separator too), `*` and `?` match within one level, `**` spans any number of levels, and `{a,b}` brace groups expand. So `brand.*` covers `brand.name` but not `brand.logo.alt`, `_*` covers a top-level `_comment` only, and `**.url` covers a `url` key at any depth. Entries obey the same bounds as file globs: at most 4096 characters, and at most 1000 patterns after brace expansion.

An excluded key, and a JSON `$schema`, is:

- never sent for translation and never billed, and it is left out of the `--dry-run` estimate, which names the count instead (`2 keys are skipped (exclude_keys): not sent for translation and not billed.`);
- written to every target with the **source** value. A target that lacks the key, or holds another value for it, is rewritten even when nothing else changed, so a translated or hand-edited value is replaced with the source one. For PO and XLIFF, whose target files carry both sides, the value is restored the next time the target is written for another reason;
- removed from targets when the source no longer has it, like any other key;
- not recorded in `.deepl-sync.lock`, so it never counts as drift for `--frozen`;
- counted in `skippedKeys` by `deepl sync status` and `deepl sync --format json`, and broken down by reason in the status `skippedByReason` field (`excluded_key`);
- never pushed to a TMS (reported under the `excluded_key` reason), and kept at the source value by `deepl sync pull`, whatever the export holds for it.

### Bilingual formats: PO and XLIFF

Nine of the eleven formats are monolingual -- a target file holds translations and nothing else, so its values *are* the translations. Gettext PO and XLIFF are **bilingual**: one file carries both sides, the source in `msgid` / `<source>` and the translation in `msgstr` / `<target>`. Every sync path that needs "the translation this target file already holds" therefore reads the translation side, never the source side:

| Path | What it reads from a PO / XLIFF target |
|------|----------------------------------------|
| `deepl sync` | The existing `msgstr` / `<target>` is carried forward for a key the lockfile calls up to date, so a reviewed translation survives a run that rewrites the file because a *sibling* key changed |
| `deepl sync push` | The `msgstr` / `<target>` is what gets uploaded, unless it is flagged `fuzzy` or carries a review `state` |
| `deepl sync validate` | Placeholder and structure checks compare the `msgstr` against the `msgid` |
| `deepl sync pull` | For a key the export does not carry, the existing `msgstr` is kept |
| `deepl sync audit` | Terminology consistency is measured across translations |

**An empty translation side means untranslated, not empty.** A `msgstr ""`, a `<trans-unit>` with no `<target>`, and an empty `<target></target>` all read as "this key has no translation yet": `sync` translates the key rather than pinning the empty string, and `push` skips it (see below). This differs from the monolingual formats, where an empty value is a deliberate translation and is preserved.

**A `#, fuzzy` msgstr is a translation the catalog will not ship.** Gettext marks an entry `fuzzy` to mean "there is a translation here, but it needs review" — `msgmerge` writes it when a source string changes and it matched an old translation, and reviewers set it by hand. `msgfmt` leaves such an entry out of the compiled `.mo`, so the application shows the **msgid**. The CLI therefore counts it as its own `needsReview` category rather than as complete, and its numbers now agree with the oracle's: on a two-key catalog with one entry flagged, `msgfmt --statistics` says `1 translated message, 1 fuzzy translation` and `deepl sync status` says `50% (0 missing, 0 outdated, 1 needs review)` where it used to say `100%`.

What the CLI does **not** do is act on it. The msgstr is a reviewer's draft and the lockfile records that key as translated against an unchanged source, so `deepl sync` carries the value and the flag forward untouched, re-translates nothing and bills nothing — reading it as untranslated would replace a human's in-progress work with machine output, which is the one outcome worse than an overstated percentage. `deepl sync push` skips the key under the `needs_review` reason rather than uploading a draft as approved. `sync --frozen` does not treat it as drift, because a fuzzy entry is a normal, transient state that only a human review clears. Two ways out, both measured: **remove the flag** and the key counts complete again (`msgfmt`: `2 translated messages`), or **clear the msgstr** and the next `deepl sync` translates it afresh (`msgfmt`: `1 translated, 1 untranslated`, then `2 translated messages`).

**An XLIFF review `state` says the same thing, and is read the same way.** XLIFF 1.2 records it on `<target>`, 2.0 on `<segment>`, and the CLI counts a unit whose translation is present as `needsReview` when that attribute makes an explicit claim that the translation is not finished:

| Version | Where | Counted as needing review | Counted as complete |
|---------|-------|---------------------------|---------------------|
| 1.2 | `<target state="...">` | `new`, `needs-translation`, `needs-l10n`, `needs-adaptation`, `needs-review-translation`, `needs-review-l10n`, `needs-review-adaptation` | `translated`, `signed-off`, `final` |
| 2.0 | `<segment state="...">` | `initial` | `translated`, `reviewed`, `final` |

An **absent** attribute counts as complete in both versions, and so does a value neither list names. That is deliberate, and it is why an existing project's coverage does not move: absence is what the CLI itself writes and what a file from a toolchain with no review workflow carries, so reading it as unfinished would report every such project as needing review. It means the CLI does **not** apply 2.0's documented `initial` default to a segment with no `state` — only an explicit claim counts. `state-qualifier` (1.2) and `subState` (2.0) are different attributes with their own vocabularies and are not read. There is no `msgfmt` equivalent to arbitrate this, so unlike the PO numbers above these are the CLI's policy rather than an oracle's.

Everything else matches the PO case: the `<target>` is carried forward untouched, nothing is re-translated or re-billed, `push` skips the key under `needs_review`, and `sync --frozen` does not treat it as drift. Two ways out, both measured: **change the state** to `translated` and the key counts complete again with **no API call**, or **empty the `<target>`** and the next `deepl sync` translates it afresh.

**A state the CLI writes over describes what the CLI wrote.** When `reconstruct` replaces a `<target>`'s content, a `state` attribute already on that element (1.2) or on its `<segment>` (2.0) becomes `translated`. Otherwise the file would contradict itself: a source XLIFF exported with `<target state="needs-translation"></target>` placeholders — a common CAT-tool shape — produced a target file whose every unit said it still needed translating about a string the CLI had just translated, and every one of those keys would then be reported as needing review forever. An element carrying no `state` gains none. A `state` on a unit whose translation is **unchanged** is never touched, which is what keeps a reviewer's `needs-review-translation` alive through a run that translates a *sibling* key.

**PO entries need no blank line between them.** The blank-line separator is a convention `msgfmt -c` does not require, and a catalog written without it — after the header or between messages — is read and written entry by entry all the same. An entry ends at the first line that is not a continuation of its translation: a comment, a `msgctxt`, or the next `msgid`. Layout is preserved either way, so a catalog that arrived without the separators keeps that shape on the way out.

## Configuration

### `.deepl-sync.yaml`

This file defines what `deepl sync` translates. It lives in your project root and should be committed to version control.

```yaml
version: 1
source_locale: en
target_locales:
  - de
  - fr
  - es
  - ja

buckets:
  json:
    include:
      - "locales/en.json"
      - "locales/en/*.json"
    exclude:
      - "locales/en/generated.json"

translation:
  formality: default
  model_type: prefer_quality_optimized
  glossary: my-project-terms
  translation_memory: my-tm
  translation_memory_threshold: 80
  instruction_templates:
    button: "Keep translation concise, maximum 3 words."
    th: "Table column header. Maximum 2 words."

context:
  enabled: true
  scan_paths:
    - "src/**/*.{ts,tsx}"
  overrides:
    save: "Save button in document editor toolbar"
    close: "Close button in modal dialog"
```

### Schema Reference

**Validation.** Unknown fields are rejected at every nesting level (top-level, buckets, translation, context, validation, sync, tms, locale_overrides) with a `ConfigError` (exit 7). Typos produce a did-you-mean hint pointing at the closest known field — for example, `target_locale: en` (singular) reports `Unknown field "target_locale" in .deepl-sync.yaml top level` with the hint `Did you mean "target_locales"?`.

#### Top-level fields

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `version` | `number` | Yes | -- | Config schema version (currently `1`) |
| `source_locale` | `string` | Yes | -- | BCP-47 source language code (e.g., `en`, `de`, `ja`) |
| `target_locales` | `string[]` | Yes | -- | List of target language codes |

#### `buckets`

Each bucket maps a format name to a set of file patterns. The format name must be one of: `json`, `formatjs`, `yaml`, `toml`, `po`, `android_xml`, `ios_strings`, `xcstrings`, `arb`, `xliff`, `properties`, `laravel_php`. The name is not checked at config load: `deepl sync` exits 6 (`ValidationError`, `No parser for format …`) on a bucket with any other name, while `status`, `validate`, `export`, `push` and `pull` skip it.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `include` | `string[]` | Yes | Glob patterns for source files to include |
| `exclude` | `string[]` | No | Glob patterns for source files to exclude |
| `exclude_keys` | `string[]` | No | Key-path globs for keys that are never translated; they are copied to every target with the source value. See [Keys that are never translated](#keys-that-are-never-translated). |
| `target_path_pattern` | `string` | No | Template for target file paths. Use `{locale}` for the target locale and `{basename}` for the source filename. Required for formats where the source locale is not in the source file path (e.g., Android XML, XLIFF). |
| `key_style` | `string` | No | Accepted for compatibility and ignored: each parser keeps the key structure the file already has. |

**Target path bounds.** A `target_path_pattern` may not contain `..` and may not resolve into `.git/` or `.github/`. It also may not begin with `-`, and neither may the target path it renders to: a rendered path is handed to `git` as a single argument, where a leading dash is parsed as an option rather than a filename. A dash anywhere else is fine, so the canonical Android `res/values-{locale}/strings.xml` is unaffected. A dash-leading pattern fails at config load with `ConfigError` (exit 7); a dash-leading rendered path — which `{basename}` and the default locale-substitution path can both produce from a source file whose own name begins with `-` — fails with `ValidationError` (exit 6), naming the path.

**Glob pattern bounds.** Every glob string in the config — `include`, `exclude`, top-level `ignore`, and `context.scan_paths` — must expand to at most 1000 paths through its brace groups and be at most 4096 characters long. Both bounds are fixed and cannot be raised in the config: brace expansion is a product, so `{a,b}` repeated 20 times is only 107 characters but expands to over a million paths and exhausts the heap before any file is read. A pattern past either bound fails at config load with `ConfigError` (exit 7), naming the field. Realistic patterns are far below the cap — `{en,de,fr}/**/*.{json,yaml,yml}` expands to 9.

#### `translation`

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `formality` | `string` | No | `default` | Formality level: `default`, `more`, `less`, `prefer_more`, `prefer_less`, `formal`, `informal` |
| `model_type` | `string` | No | -- | Model type: `quality_optimized`, `latency_optimized`, `prefer_quality_optimized`. Unset sends no `model_type`, so the API's default applies |
| `glossary` | `string` | No | -- | Glossary name or ID, or `auto` for automatic glossary management |
| `translation_memory` | `string` | No | -- | Translation memory name or UUID. Requires `model_type` to be `quality_optimized` or unset; any other value is rejected at config load (ConfigError, exit 7). See [Translation memory](#translation-memory). |
| `translation_memory_threshold` | `number` | No | `75` | Minimum match score 0–100 (requires `translation_memory`). Non-integer or out-of-range values exit 7 (ConfigError). |
| `custom_instructions` | `string[]` | No | -- | Custom instructions passed to the DeepL API |
| `style_id` | `string` | No | -- | Style ID for consistent translation style |
| `locale_overrides` | `object` | No | -- | Per-locale overrides for `formality`, `model_type`, `glossary`, `translation_memory`, `translation_memory_threshold`, `custom_instructions`, `style_id`. Each one replaces the top-level value for that locale's requests |
| `instruction_templates` | `object` | No | -- | Per-element-type instruction templates. Built-in defaults cover 16 element types: `button`, `a`, `h1`-`h6`, `th`, `label`, `option`, `input`, `title`, `summary`, `legend`, `caption`. User-provided templates override defaults. Only effective for locales supporting custom instructions: DE, EN, ES, FR, IT, JA, KO, ZH. See [Translation Strategies](#translation-strategies). |
| `length_limits.enabled` | `boolean` | No | `false` | Enable length-aware translation instructions. Adds "Keep under N characters" per key based on source text length and locale expansion factors. Only applies to length-constrained element types (button, th, label, option, input, title) for keys sent via per-key API calls. |
| `length_limits.expansion_factors` | `object` | No | built-in defaults | Per-locale expansion factors relative to English source. Built-in defaults: DE 1.3, FR 1.3, ES 1.25, JA 0.5, KO 0.7, ZH 0.5, etc. Based on industry-standard approximations (IBM, W3C). User-overridable. |

##### `glossary: auto`

Setting `translation.glossary: auto` enables automatic project glossaries. Each time `deepl sync` runs, the engine scans completed translations for source terms that appear in at least three distinct keys with a consistent translation across all of them, and creates (or updates) a DeepL glossary per target locale named `deepl-sync-{source}-{target}`. On the first run the glossary is created; on subsequent runs the existing glossary is found by name and its entries are replaced with the freshly computed set in a single `PATCH /v3/glossaries/{id}` call per locale — rather than one API call per added or removed term. The glossary list response is also cached for the duration of a sync run, so multi-locale projects issue one `GET /v3/glossaries` lookup total instead of one per locale. The resulting `glossary_id` is stored in the lockfile under `glossary_ids` (keyed by `{source}-{target}` pair) so you can see which glossary the engine is tracking. Only source terms of 50 characters or fewer are considered.

##### Translation memory

Set `translation.translation_memory` to a translation memory name or UUID to reuse approved translations across a sync run. Translation memories are authored and uploaded through the DeepL web UI; the CLI never creates or edits them. Names are resolved to UUIDs once via `GET /v3/translation_memories` and cached for the remainder of the invocation, so a multi-locale sync issues at most one list call per unique name. TM composes with glossary — both `glossary_id` and `translation_memory_id` are sent on the same translate call when both are configured.

Translation memories require `model_type: quality_optimized`, or no `model_type` at all. A `model_type` inside `translation.locale_overrides.<locale>` replaces `translation.model_type` for that locale's requests. Other values are rejected at config load with `ConfigError` (exit 7), before any API call is made. Threshold propagates from YAML into each translate request (default 75, range 0–100); `translation_memory_threshold` without `translation_memory` is inert. Per-locale `locale_overrides.<locale>.translation_memory` takes precedence over the top-level `translation.translation_memory`; `locale_overrides.<locale>.translation_memory_threshold` falls back to the top-level threshold when unset. See [Is translation memory actually being applied?](#is-translation-memory-actually-being-applied) for verification steps.

#### `context`

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `enabled` | `boolean` | No | `false` | Enable auto-context extraction from source code |
| `scan_paths` | `string[]` | No | `['src/**/*.{ts,tsx,js,jsx}']` | Glob patterns for source files to scan for context |
| `function_names` | `string[]` | No | `['t', 'i18n.t', '$t', 'intl.formatMessage']` | Function names to search for key usage. Both string literal calls (`t('key')`) and template literal calls (`` t(`prefix.${var}`) ``) are matched. |
| `context_lines` | `number` | No | `3` | Number of surrounding code lines to include as context |
| `overrides` | `object` | No | -- | Manual context strings per key (e.g., `save: "Save button in toolbar"`). Overrides auto-extracted context. |

Template literal calls like `` t(`features.${key}.title`) `` are resolved against the known keys in your source locale files. The interpolation is treated as a wildcard, so the pattern `features.*.title` matches `features.incremental.title`, `features.multiformat.title`, etc. Each matched key inherits the surrounding source code as context. This is useful for idiomatic React/Vue i18n patterns that iterate over keys dynamically.

When context scanning is enabled, two additional signals are automatically extracted:

- **Key path context**: The i18n key hierarchy (e.g., `pricing.free.cta`) is parsed into a natural-language description (`"Call-to-action in the pricing > free section."`) and prepended to the context string sent to the API. This helps the API disambiguate short strings like "Save" (verb vs noun).

- **Element type detection**: The HTML/JSX element type surrounding each `t()` call (e.g., `<button>`, `<h2>`, `<th>`, `<summary>`, `<legend>`, `<caption>`) is extracted and stored. This feeds into instruction templates (see `translation.instruction_templates`) to auto-generate element-aware `custom_instructions`. Built-in templates cover 16 element types; user-provided templates override defaults.

#### Translation Strategies

When context extraction is enabled, keys are translated using one of four strategies:

| Strategy | When used | API calls | Quality | Speed |
|----------|-----------|-----------|---------|-------|
| **Section context** (default) | Keys with auto-extracted context, grouped by i18n section | One batch per section (e.g., all `nav.*` keys together) | Good | Fast |
| **Per-key context** (`--no-batch`) | All keys with context, sent individually | One API call per key | Best | Slow |
| **Element instructions** | Keys with detected element type + matching template, no context | One batch per element type | Good | Fast |
| **Plain batch** (`--batch`) | All keys, or keys with no context/instructions | One batch per 50 keys | Baseline | Fastest |

**Default behavior:** Keys with auto-extracted context are **grouped by their parent i18n section** (e.g., all keys under `nav.*` share the context `"Used in the nav section."`) and sent as a single batch per section. This is ~3.4x faster than per-key while still providing context for disambiguation.

**Batching mode comparison (benchmark results, 3 target locales):**

| Mode | 1K keys | 5K keys | 10K keys |
|------|---------|---------|----------|
| `--batch` (no context) | ~2s | ~2s | ~2.5s |
| Default (section-batched) | ~30s | ~2.5 min | ~5 min |
| `--no-batch` (per-key) | ~105s | ~9 min | ~17 min |

**Guidelines:**
- For **incremental syncs** (1-50 changed keys): default mode is fast regardless of project size (<1s)
- For **first sync** of large projects (5K+ keys): default mode completes in minutes, which is reasonable for a one-time operation
- Use `--batch` when speed matters more than context quality (CI pipelines, rapid iteration)
- Use `--no-batch` when you need maximum context precision for every key (critical UI copy, small projects)

**Strategy output:** The sync summary shows how many keys used each strategy:

```
Sync complete: 42 new, 3 updated (12,450 chars, ~$0.31 (Pro tier estimate))
  context: 18 keys, instructions: 12 keys (button: 8, label: 4)
```

The breakdown is printed in text output only; `--format json` does not include it.

**Notes:**
- Custom instructions are only supported by the DeepL API for 8 locales: DE, EN, ES, FR, IT, JA, KO, ZH. For other target locales, keys that would use element instructions fall back to plain batch. A warning is shown if `instruction_templates` is configured but context scanning is disabled or no element types are detected.
- Keys with manual `context.overrides` always use per-key translation regardless of batching mode.
- No-op syncs (nothing changed) complete in <200ms on typical projects.

**Rollback:** If auto-generated instructions or section context produce an undesirable translation for a specific key, edit the target file manually. The lock file preserves translations by source hash — manual edits persist across syncs as long as the source text is unchanged. Use `--force` to re-translate all keys (this overwrites manual edits, and no `.deepl.bak` survives a successful run — which is why `--force` needs a terminal to confirm on, or an explicit `--yes`).

#### `validation`

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `check_placeholders` | `boolean` | No | `true` | Validate placeholder and ICU preservation in translations. Set `false` to write translations that fail validation |
| `fail_on_error` | `boolean` | No | `false` | Raise `ValidationError` (exit 6) instead of finishing as a partial failure when validation errors are detected |
| `validate_after_sync` | `boolean` | No | `true` | Run validation on each translation before it is written |
| `fail_on_missing` | `boolean` | No | `true` | With `--frozen`, fail on new/missing translations |
| `fail_on_stale` | `boolean` | No | `true` | With `--frozen`, fail on stale (source-changed) translations |

**Corrupt translations are withheld, not written.** A translation that loses a
placeholder or has its ICU structure rewritten by the engine (an
`error`-severity check) never reaches the target file. The key keeps whatever
the target file already held, the lock records it as `status: "failed"`, and the
next sync retries it — so a run with validation errors reports at least one
failed key and exits 12 (or 6 with `fail_on_error: true`). Warnings — an extra
placeholder, a missing HTML tag, an untranslated string, an unusual length
ratio — are reported but still written.

Because a withheld key is retried, an engine that keeps returning the same
corrupt output is billed again on every run. The warning names the affected keys
and the check that rejected them; set `check_placeholders: false` to accept the
output instead, or fix the source string.

#### `sync`

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `concurrency` | `number` | No | `5` | Maximum number of parallel locale translations |
| `batch_size` | `number` | No | -- | Accepted for compatibility and ignored: batches hold at most 50 strings |
| `batch` | `boolean` | No | -- | When `true`, force all keys into plain batch (fastest, no context). When `false`, force per-key context (slowest, max quality). When unset, use section-batched context (default, good balance). |
| `max_characters` | `number` | No | -- | Cost cap: abort sync if estimated characters exceed this limit (override with `--force`) |
| `backup` | `boolean` | No | `true` | Create `.deepl.bak` copies of target files before overwriting; cleaned up after successful sync |
| `max_scan_files` | `number` | No | `50000` | Hard ceiling on the number of files matched by `context.scan_paths`. Prevents a misconfigured pattern from wedging the CLI on shared CI with huge source trees and slow disks. Exceeding the cap throws `ValidationError` with a suggestion to narrow the pattern. Positive integer. |
| `bak_sweep_max_age_seconds` | `number` | No | `300` (5 min) | How long a redundant `.deepl.bak` sibling is left on disk before the startup sweep removes it. Only ever applies to a backup whose target already holds the same bytes -- one whose target has diverged is kept however old it is (see [Watch Mode](#watch-mode-deepl-sync---watch)). Positive integer. |
| `limits.max_entries_per_file` | `number` | No | `25000` | Per-file parser cap on extracted entry count. Files exceeding this are skipped with a warning. Hard ceiling: `100000`. Values above the ceiling fail at config load with `ConfigError` (exit 7). |
| `limits.max_file_bytes` | `number` | No | `4194304` (4 MiB) | Per-file parser cap on on-disk size, checked via `fs.stat` before read. Files exceeding this are skipped with a warning. Hard ceiling: `10485760` (10 MiB). Values above the ceiling fail at config load with `ConfigError` (exit 7). |
| `limits.max_depth` | `number` | No | `32` | Per-file parser cap on nesting depth. Protects against stack-overflow on adversarial input. Consumed by the Laravel PHP and JSON parsers (the ones that walk their tree recursively); other formats are bounded by their own parser instead. Files exceeding this are skipped with a warning, and the rest of the run continues. Hard ceiling: `64`. Values above the ceiling fail at config load with `ConfigError` (exit 7). |
| `limits.max_source_files` | `number` | No | `10000` | Per-bucket cap on how many source files a single `include` glob may match. Buckets exceeding this are **skipped entirely with a warning** — the assumption is that a glob which returned 10k+ files is picking up an unintended vendored tree. Narrow the `include` pattern or raise the cap. Hard ceiling: `1000000`. Values above the ceiling fail at config load with `ConfigError` (exit 7). |

#### `tms`

Optional integration with a translation management system (TMS) for collaborative editing and human review workflows. Any TMS that implements the REST contract below can be wired up; `deepl sync push` sends translations to the TMS for human review, and `deepl sync pull` retrieves approved translations back into local files.

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `enabled` | `boolean` | Yes | -- | Enable TMS integration |
| `server` | `string` | Yes | -- | TMS server URL. HTTPS required, waived only for `http://localhost` and `http://127.0.0.1` -- write a local TMS as `http://localhost`, which reaches it whether it is bound to `127.0.0.1`, to `::1` or to every interface; `http://[::1]` and other loopback spellings are refused. When the credential comes from the environment, the hostname must also be approved -- see [TMS destination trust](#tms-destination-trust) |
| `project_id` | `string` | Yes | -- | TMS project identifier |
| `timeout_ms` | `number` | No | `30000` | Per-request timeout in milliseconds for TMS HTTP calls (positive integer). Aborts the request via `AbortController` when exceeded. |
| `push_concurrency` | `number` | No | `10` | Maximum number of in-flight `PUT /keys/{keyPath}` requests during `deepl sync push`. Positive integer. Applied per (file, locale) batch of entries; aborts remaining pushes on first failure. |

**Credentials are not configurable here.** `TMS_API_KEY` and `TMS_TOKEN` are the only source. This file is committed, so a credential written into it is a secret in version control -- present in every clone and fork, and surviving its own deletion in git history. `tms.api_key` and `tms.token` were accepted through `2.0.0`'s predecessors with a warning; they now fail config load with a `ConfigError` (exit 7) that names the environment variable to use instead. The message never quotes the value. If a credential was ever committed, rotate it: removing it from the file does not remove it from history.

**Removed fields.** `auto_push`, `auto_pull` and `require_review` were accepted by the schema through `1.x`, and no code ever read any of them -- a `require_review` a user configured expecting a human gate before pull got no gate and no warning. All three now fail config load with a `ConfigError` (exit 7) naming them, rather than being silently tolerated. Push and pull after or before a sync by running `deepl sync push` / `deepl sync pull` explicitly, which also keeps the credential and destination decision on a command you typed. A review gate cannot be enforced from the CLI side because the export contract below carries no per-entry review flag; use [`deepl sync pull --dry-run`](#deepl-sync-pull) to preview a pull and review the result before committing it.

##### TMS destination trust

`server` is chosen by this file, which lives in the checkout, while `TMS_API_KEY` / `TMS_TOKEN` come from the operator's environment. A checkout you do not control could therefore name the host that receives your credential and every translated string. Before a credential is attached to a request, the destination hostname must be approved in the operator's own configuration:

```bash
# Approve a destination up front (comma-separate several hosts)
deepl config set tms.allowedServers tms.example.com
```

- Listed in `tms.allowedServers` → the run proceeds silently.
- Not listed, interactive terminal → the CLI names the host and what would be sent, and asks once. Answering yes records the hostname in **user** config (`~/.config/deepl-cli/config.json`), never in the repository, so the answer survives a fresh clone of the same project and does not travel with the repo.
- Not listed, no terminal (`--no-input`, CI) or declined → exit 7 (`ConfigError`) naming the host and the exact `deepl config set` command. Nothing is sent.

Matching is against a parsed URL hostname: exact and case-insensitive, ignoring scheme, port and path. A listed `example.com` does **not** approve `tms.example.com`, and there are no wildcards. `localhost` and `127.0.0.1` are **not** exempt — a co-tenant process listening on loopback is still an exfiltration sink, even though `buildUrl` waives the HTTPS requirement for them.

The gate applies whenever `TMS_API_KEY` or `TMS_TOKEN` is set. With neither set, `push` and `pull` send no credential and the destination is not checked, so an unauthenticated request goes to whatever `tms.server` names.

`deepl sync push` and `deepl sync pull` print the resolved destination origin on success in both text and JSON output, so a redirected destination is visible in logs even for an already-approved host.

##### TMS reliability: timeouts and retries

Each TMS HTTP request is bounded by `tms.timeout_ms` (default 30000 ms) using an `AbortController`. If the configured timeout elapses before the server responds, the client raises a `TmsTimeoutError` rather than hanging indefinitely.

A TMS that never answers at all is reported the same way: a refused connection, an unresolvable hostname or any other failure of the request itself exits **5** (`NetworkError`) with the method, the URL and the underlying code (`TMS request failed: PUT https://tms.example.com/api/projects/p/keys/greeting: ECONNREFUSED`). Which of those failures are retried is listed below.

`429 Too Many Requests` and `503 Service Unavailable` responses, along with transient network errors (`ECONNRESET`, `ETIMEDOUT`, `ECONNREFUSED`, `EAI_AGAIN`) and timeouts, are retried up to 3 attempts total with jittered exponential backoff starting at ~500 ms, doubling each attempt, and capped at ~10 s (±25% jitter). All other `4xx` responses (including `401`/`403` auth failures) are not retried. When a non-2xx response is finally surfaced to the caller, up to 1 KB of the response body is appended to the error message so operators can diagnose the failure without reproducing it under `curl`.

`deepl sync push` issues per-key `PUT` requests concurrently, bounded by `tms.push_concurrency` (default 10). A 5000-key × 10-locale project at ~100 ms round-trip completes in minutes instead of hours. Pushes abort on first failure — a partial push is confusing and operators re-run after fixing the underlying cause — so the semantic is fail-fast, and the caller retries.

##### TMS REST contract

The built-in `push`/`pull` client expects the TMS server to implement these endpoints (`{server}` and `{projectId}` come from the `tms:` config block):

| Method | Path | Purpose |
|--------|------|---------|
| `PUT` | `{server}/api/projects/{projectId}/keys/{keyPath}` | Push a single translation. Request body: `{"locale":"de","value":"Hallo"}` |
| `GET` | `{server}/api/projects/{projectId}/keys/export?format=json&locale={locale}` | Pull approved translations. Response: `{ "key": "translated value", ... }` |
| `GET` | `{server}/api/projects/{projectId}` | Project status (reserved; not currently consumed by the CLI) |

Authentication is sent as an `Authorization` header. When `TMS_API_KEY` is set the header is `ApiKey {TMS_API_KEY}`; when `TMS_TOKEN` is set it is `Bearer {TMS_TOKEN}`. Any TMS implementing this contract — DeepL's own, or a self-hosted bridge in front of Crowdin/Lokalise/Phrase/etc. — can be used.

#### `ignore`

An array of glob patterns for files to exclude from sync across all buckets.

```yaml
ignore:
  - "*.test.json"
  - "**/fixtures/**"
```

### `.deepl-sync.lock`

The lockfile is auto-generated and should be committed to version control. It stores content hashes for each source string so that subsequent syncs only translate what changed. Never edit this file manually.

**Recovery.** If sync encounters a lockfile with an unsupported `version` or invalid JSON, it copies the existing file to `.deepl-sync.lock.bak-<tag>-<timestamp>` (tag is `corrupt`, `v-unknown`, or `v<N>`) before resetting in-memory state and continuing with a full re-sync. The backup path is logged at WARN level so you can restore it from the working tree if needed.

**Malformed structure.** A lockfile that parses as JSON at the supported version is still checked member by member before it is used, because it is read from the repository and every level of it can be wrong. A per-file map, an entry, an entry's `translations` container or an individual translation that is not an object is **dropped**, and the keys behind it are translated again on that run. Dropping is per member rather than per file: discarding a whole lockfile over one bad entry would re-translate — and re-bill — the entire project. The count is reported at WARN level with a `-malformed` backup, so the original is recoverable. `entries` that is not a map at all (an array, for instance) carries nothing to salvage and takes the full re-sync path above, tagged `-entries-not-a-map`. The `stats` block is never read for its own sake — it is derived from `entries` and recomputed on write — so it is recomputed on read rather than trusted, and a missing or malformed `stats` is repaired silently.

Each translation entry in the lockfile records:

| Field | Description |
|-------|-------------|
| `hash` | Content hash of the source string at time of translation |
| `translated_at` | ISO 8601 timestamp |
| `status` | `translated` or `failed` |
| `character_count` | Characters billed by the DeepL API for this translation |
| `context_sent` | `true` when source code context was included in the API request |
| `review_status` | `machine_translated` (set by `--flag-for-review`) or `human_reviewed`. The CLI only ever writes `machine_translated`; `human_reviewed` is honoured when a person or another tool sets it, and is never inferred from a TMS pull. Absent means unknown |

**Formatting.** Containers are written one key per line, but each translation entry is written on a **single line**:

```json
"translations": {
  "de": {"hash": "185f8db32271", "review_status": "human_reviewed", "status": "translated", "translated_at": "2026-04-20T08:12:03Z"}
}
```

This is a merge-safety property, not a style choice. A translation is only meaningful whole — its hash, timestamp and review status all describe one act of translating. With one field per line, `git merge` treats those fields as independently mergeable units: a branch that changed only `review_status` and a branch that changed only `translated_at` merge **with no conflict at all** into an entry that existed on neither branch, labelling machine output `human_reviewed` while carrying a timestamp from the other branch. One line per entry makes the smallest region git can produce a whole entry, so such an overlap conflicts and reaches [`deepl sync resolve`](#deepl-sync-resolve) instead of being silently combined. Keys are sorted, so the diff for a changed translation is a single line.

The `stats` block is written on one line for a neighbouring reason:

```json
"stats": {"last_sync": "2026-04-20T08:12:03Z", "total_keys": 412, "total_translations": 1236}
```

`stats` sits two lines below `generated_at`, and every write changes both, so git joins the two into a single conflict region. Expanded over five lines, that region opens inside `stats` and closes outside it — not a member list any parser can read, so `sync resolve` could not merge it and fell back to picking a side by byte length, warning about possible data loss on **every** ordinary lockfile merge. On one line the region stays a member list the resolver merges normally, and a `length-heuristic` warning again means what it says.

Upgrading from an earlier release reformats every existing lockfile on the next write, which produces one large diff. It is a formatting change only — no entry's content changes.

### Multiple Buckets

You can define multiple buckets to handle different file formats in the same project:

```yaml
version: 1
source_locale: en
target_locales: [de, fr, ja]

buckets:
  json:
    include:
      - "web/locales/en/**/*.json"
  android_xml:
    include:
      - "android/app/src/main/res/values/strings.xml"
    target_path_pattern: "android/app/src/main/res/values-{locale}/strings.xml"
  ios_strings:
    include:
      - "ios/en.lproj/Localizable.strings"
  xliff:
    include:
      - "src/locale/messages.xlf"
    target_path_pattern: "src/locale/messages.{locale}.xlf"
```

## Commands

### `deepl sync` (default -- translate)

Run the sync engine: scan, diff, translate, and write target files.

```bash
deepl sync [OPTIONS]
```

**Options:**

| Flag | Description |
|------|-------------|
| `--dry-run` | Preview changes without translating |
| `--frozen` | Fail (exit 10) if any translations are missing or outdated; for CI/CD |
| `--ci` | Alias for `--frozen` |
| `--force` | Re-translate all strings, ignoring the lockfile. **Also bypasses the `sync.max_characters` cost cap** — a forced run can re-bill every key. Preview cost with `--dry-run` first. Billing safety guards: `--watch --force` is rejected at startup with `ValidationError` (exit 6); interactive mode prompts for confirmation (add `--yes`/`-y` to skip in scripts); **without a terminal to prompt on — CI, a git hook, cron, a container entrypoint, `< /dev/null`, `--no-input` — `--force` is refused with exit 6, so `--yes` is the only way to run it unattended.** |
| `--locale <langs>` | Sync only specific target locales (comma-separated) |
| `--concurrency <n>` | Max parallel locale translations (default: 5) |
| `--batch` | Force plain batch mode (fastest, no context or instructions). |
| `--no-batch` | Force per-key mode (slowest, individual context per key). Default: section-batched context. |
| `--format <fmt>` | Output format: `text` (default), `json` |
| `--formality <level>` | Override formality: `default`, `more`, `less`, `prefer_more`, `prefer_less`, `formal`, `informal` |
| `--model-type <type>` | Override model type: `quality_optimized`, `prefer_quality_optimized`, `latency_optimized` |
| `--glossary <id>` | Override glossary name or ID |
| `--scan-context` / `--no-scan-context` | Enable or disable source-code context scanning (key paths, HTML element types). Overrides `context.enabled` only; other `context.*` settings in `.deepl-sync.yaml` (patterns, excludes, etc.) are preserved. Bare `--context` on `sync` is rejected — use `--scan-context` instead. |
| `--auto-commit` | Auto-commit translated files after sync (requires git) |
| `--flag-for-review` | Mark translations as `machine_translated` in lock file for human review |
| `--watch` | Watch source files and auto-sync on changes |
| `--debounce <ms>` | Debounce delay for watch mode (default: 500ms) |
| `-y`, `--yes` | Confirm `--force` without a prompt. Required to run `--force` unattended (no terminal, `--no-input`, CI) |
| `--break-lock` | Take the sync lock even when `.deepl-sync.lock.pidfile` names a process that looks alive. Unsafe if that sync really is running -- see [Concurrent sync](#concurrent-sync) |
| `--sync-config <path>` | Path to `.deepl-sync.yaml` (default: auto-detect) |

**Examples:**

```bash
# Sync all locales
deepl sync

# Preview what would be translated
deepl sync --dry-run

# CI/CD: fail if translations are out of date
deepl sync --frozen

# Re-translate everything from scratch
deepl sync --force

# Sync only German and French
deepl sync --locale de,fr

# Watch mode: auto-sync on source file changes
deepl sync --watch

# Force batch mode (fastest, no context)
deepl sync --batch

# Force per-key context (slowest, maximum quality)
deepl sync --no-batch

# JSON output for scripting
deepl sync --format json
```

> **Context, instructions, and batching:** By default, keys with context are grouped by i18n section (e.g., all `nav.*` keys share context) and translated in section batches — ~3.4x faster than per-key while still providing disambiguation context. Keys with element-type instructions are batched by element type. Remaining keys are plain-batched. Use `--batch` to force all keys into plain batch (fastest, no context). Use `--no-batch` to force true per-key context (slowest, maximum quality). Use `--no-scan-context` to disable source-code context scanning for the current run (overrides `context.enabled` only — other `context.*` settings are preserved). Bare `--context` / `--no-context` on `deepl sync` is rejected (it collides with `deepl translate --context "<text>"`); use `--scan-context` / `--no-scan-context` instead.

**Output:**

During a sync, per-locale progress is printed as each translation completes:

```
  ✓ de: 10/10 keys (locales/en.json)
  ✓ fr: 10/10 keys (locales/en.json)
Sync complete: 2 new, 1 updated, 7 current (100 chars, <$0.01 (Pro tier estimate))
```

Each locale shows `✓` when all translations succeeded, or `✗` when some failed. The format is `locale: translated/attempted`.

When some translations failed, the summary line names how many. The key counts describe the **diff** — how many keys were new, updated or current — not how many were successfully translated, so without this the line read as though every diffed key had landed:

```
  ✗ de: 50/200 keys (locales/en.json)
Sync complete: 200 new (150 translations failed)
```

The count totals every locale, so a run failing 4 keys in `de` and 3 in `fr` reports `7 translations failed`. Exit code is 12 (partial failure).

In `--dry-run` mode, the output includes estimated characters and cost (computed from source string lengths × the target locales the run would actually translate, no API calls):

```
[dry-run] No translations performed.
Sync complete: 12 new, 3 updated across 5 languages
This sync: ~4,500 chars, ~$0.11 (Pro tier estimate)
```

The estimate covers repair work as well as new work. A key the lock file calls translated that its target file no longer holds is counted `current` in the summary — it is current as far as the lock file goes — so the run says why the estimate is not zero:

```
[dry-run] No translations performed.
Sync complete: 2 current across 1 language
1 key is recorded as translated in the lock file but could not be confirmed in
the target file, so a real run would translate it again. Run `deepl sync status`
to see which keys, in which file, and why.
This sync: ~12 chars, <$0.01 (Pro tier estimate)
```

Cost estimates use the DeepL Pro rate ($25 per 1 million characters). If you are on the Free tier or a different plan, your actual cost will differ. Check your account tier at [deepl.com](https://deepl.com) to determine the applicable rate.

With `--format json`, the result includes `estimatedCharacters`, `targetLocaleCount`, `estimatedCost`, and `rateAssumption: "pro"` (indicating the estimate is based on Pro-tier pricing). A `perLocale` array provides per-locale totals.

**stdout/stderr split (stable contract).** The final JSON payload — the success result, or the error envelope when the command fails — is written to **stdout**, so `deepl sync --format json > out.json` captures a parseable file in both cases. Progress events (both `key-translated` and `locale-complete`) are streamed to **stderr** as JSON lines during the sync, enabling programmatic progress monitoring without polluting the consumer contract on stdout. On failure, `--format json` emits the nested error envelope `{"ok":false,"error":{"code":"...","message":"...","suggestion":"..."},"exitCode":N}` to **stdout** and exits non-zero; the `error.code` field matches the error class name (e.g. `ConfigError`). Warnings — the CLI's own and the Node runtime's — go to stderr, so they can never break a consumer parsing stdout.

### `deepl sync init`

Interactive setup wizard that creates `.deepl-sync.yaml` by scanning your project.

```bash
deepl sync init [OPTIONS]
```

**Options:**

| Flag | Description |
|------|-------------|
| `--source-locale <code>` | Source locale code |
| `--target-locales <codes>` | Target locales (comma-separated) |
| `--file-format <type>` | File format (choices: `json`, `formatjs`, `yaml`, `toml`, `po`, `android_xml`, `ios_strings`, `xcstrings`, `arb`, `xliff`, `properties`, `laravel_php`) |
| `--path <pattern>` | Source file path or glob pattern |
| `--sync-config <path>` | Path to `.deepl-sync.yaml` (default: auto-detect) |

`--source-lang` and `--target-langs` were accepted as deprecated aliases during `1.x` and were removed in `2.0.0`; use `--source-locale` and `--target-locales`. The `--locale` filter on `sync push` / `pull` / `status` / `export` is unchanged. `deepl translate` is unaffected — it selects its target with `-t` / `--to` and operates on strings rather than locale files.

**Examples:**

```bash
# Interactive mode (auto-detects framework)
deepl sync init

# Non-interactive with explicit options
deepl sync init --source-locale en --target-locales de,fr,es --file-format json --path "locales/en.json"
```

**Interactive target-locale picker.** The wizard's `Target locales:` checkbox offers the full DeepL target-locale set (core, regional variants like `pt-br` / `zh-hans`, and the extended tier). Eight common locales — `de`, `es`, `fr`, `it`, `ja`, `ko`, `pt-br`, `zh` — are pre-checked; everything else is available but unchecked to avoid silently billing for dozens of locales on a bare [Enter].

**Non-interactive validation.** When all four flags (`--source-locale`, `--target-locales`, `--file-format`, `--path`) are supplied, `deepl sync init` validates them before writing `.deepl-sync.yaml` and exits 6 (`ValidationError`) on any of:

- `--source-locale` appears in `--target-locales` (case-insensitive).
- `--target-locales` contains a duplicate entry (case-insensitive).
- `--target-locales` is empty after splitting on commas.
- Any `--target-locales` entry is not a loose BCP-47 code (`^[a-zA-Z]{2,8}(-[a-zA-Z0-9]{2,8})*$`). Script and region subtags such as `zh-Hans`, `pt-BR`, and `en-US-POSIX` are accepted.
- `--path` contains a `..` segment (path traversal).

If `--path` points to a file that does not yet exist (and contains no glob metacharacters), the wizard writes the config but prints a warning — the source file is expected to be present by the time `deepl sync` runs.

In non-TTY environments (CI, piped shells), all four flags are required, since there is no prompt to fill the gaps. With only some of them, `deepl sync init` warns and falls back to detection: if no i18n files are detected it exits 7 (`ConfigError`) without writing a config, and if files are detected it exits 6 (`ValidationError`), because confirming the detected project needs a terminal.

**Auto-detection:**

The init wizard scans your project for known i18n patterns. No package manifests are parsed; the only file content read is that of a candidate `.json` file, which decides between the FormatJS and JSON rows. Patterns listed with a **marker** require that file to exist at the repo root; the marker is a plain existence check that disambiguates ecosystems whose file layout alone is not unique (e.g., `.arb` is Flutter-specific but the detector adds `pubspec.yaml` as a safety net; `.php` in a `lang/` directory is unambiguous only when paired with `composer.json`).

| Framework | Detection signal | Marker | Suggested config |
|-----------|-----------------|--------|-----------------|
| react-intl / FormatJS | `lang/en.json`, `src/lang/en.json`, `locales/en.json`, or `i18n/en.json` whose every entry has the `formatjs extract` shape | — | `formatjs` bucket (listed first when found) |
| i18next / vue-i18n / next-intl | `locales/en.json`, `locales/en/*.json`, or `i18n/en.json` that is not `formatjs extract` output | — | JSON bucket (flat vs dir-per-locale emit distinct bucket patterns; when both layouts coexist the dir-per-locale form is preferred) |
| Rails canonical | `config/locales/en.yml` (or `.yaml`) | — | YAML bucket |
| Rails namespaced | `config/locales/**/en.yml` (or `.yaml`) — engines, concerns, per-namespace splits | — | YAML bucket (preserves namespace dir in `include:`) |
| Generic YAML (Hugo, Symfony, etc.) | `locales/en.yaml`, `locales/en.yml`, `i18n/en.yaml`, or `i18n/en.yml` | — | YAML bucket |
| Django / generic gettext | `locale/en/LC_MESSAGES/*.po` or a root-level `*.po` | — | PO bucket |
| Android | `res/values/strings.xml` | — | Android XML bucket + `target_path_pattern: "res/values-{locale}/strings.xml"` |
| iOS/macOS | `*.lproj/Localizable.strings` | — | iOS Strings bucket |
| Xcode String Catalog | `Localizable.xcstrings` at root, `Resources/Localizable.xcstrings`, or any `*.xcstrings` | — | xcstrings bucket (multi-locale — same file holds every locale) |
| Flutter | `l10n/app_en.arb` or any `*_en.arb` | `pubspec.yaml` | ARB bucket |
| Angular | `src/locale/messages.xlf`, `src/locale/*.xlf`, or `src/locale/*.xliff` | — | XLIFF bucket + `target_path_pattern: "src/locale/messages.{locale}.xlf"` |
| Symfony | `translations/messages.en.xlf` | — | XLIFF bucket + `target_path_pattern: "translations/messages.{locale}.xlf"` |
| go-i18n (directory) | `locales/en.toml` or `i18n/en.toml` | — | TOML bucket |
| go-i18n (root-level) | `active.en.toml` | — | TOML bucket + `active.{locale}.toml` filename template |
| Java / Spring | `src/main/resources/messages_en.properties` | — | Properties bucket |
| Laravel (9+, ≤8, Lumen) | `lang/en/*.php` or `resources/lang/en/*.php` | `composer.json` | `laravel_php` bucket |

Projects whose layout matches more than one row emit multiple candidate suggestions; the init wizard lets you pick one. Bare-root `*.strings`, `*.xlf`, and `*.xliff` are intentionally excluded — Apple's bundle model mandates `.lproj`, and root-level XLIFF is CAT-tool dump territory (Trados/memoQ/Xcode `.xcloc` extracts). Layouts outside these conventions need the four-flag non-interactive path — `--source-locale`, `--target-locales`, `--file-format`, and `--path`.

If no recognized i18n files are detected, `deepl sync init` exits 7 (`ConfigError`) and prints a remediation hint. Use all four flags explicitly to bypass detection: `deepl sync init --source-locale <locale> --target-locales <list> --file-format <format> --path <glob>`.

### `deepl sync status`

Show translation coverage for all target locales.

```bash
deepl sync status [OPTIONS]
```

**Options:**

| Flag | Description |
|------|-------------|
| `--locale <langs>` | Show status for specific locales only |
| `--format <fmt>` | Output format: `text` (default), `json` |
| `--sync-config <path>` | Path to `.deepl-sync.yaml` (default: auto-detect) |

**Example output:**

```
Source: en (142 keys)

  de  [###################.]  98%  (2 missing, 0 outdated)
  fr  [####################]  100%  (0 missing, 0 outdated)
  es  [###################.]  97%  (4 missing, 0 outdated)
  ja  [##################..]  91%  (12 missing, 0 outdated)
```

Each row shows: locale code, a 20-character ASCII progress bar (`#` = complete, `.` = anything not complete), integer coverage percentage, and a parenthetical with the missing and outdated counts -- plus `N unwritten` and `N needs review` when either is non-zero.

**JSON output:**

```bash
deepl sync status --format json
```

```json
{
  "sourceLocale": "en",
  "totalKeys": 142,
  "skippedKeys": 1,
  "skippedByReason": { "excluded_key": 1 },
  "locales": [
    { "locale": "de", "complete": 140, "missing": 2, "outdated": 0, "unwritten": 0, "needsReview": 0, "coverage": 98 },
    { "locale": "fr", "complete": 142, "missing": 0, "outdated": 0, "unwritten": 0, "needsReview": 0, "coverage": 100 },
    { "locale": "es", "complete": 138, "missing": 4, "outdated": 0, "unwritten": 0, "needsReview": 0, "coverage": 97 },
    { "locale": "ja", "complete": 129, "missing": 12, "outdated": 0, "unwritten": 0, "needsReview": 1, "coverage": 90 }
  ],
  "unwrittenByLocale": []
}
```

**Per-locale fields:** `complete` — keys with a current translation; `missing` — keys with no translation entry, or one recorded as a failed attempt; `outdated` — keys whose source content has changed since the last sync (translation exists but is stale); `unwritten` — keys the lock file records as translated that the target file does not hold (see [A string added after the first sync](#a-string-added-after-the-first-sync)); `needsReview` — keys whose translation is present but marked as needing review, a gettext `#, fuzzy` msgstr or an XLIFF review `state` (see [Bilingual formats: PO and XLIFF](#bilingual-formats-po-and-xliff)); `coverage` — integer 0–100 computed as `complete / (complete + missing + outdated + unwritten + needsReview) * 100`. Neither `unwritten` nor `needsReview` is ever counted as `complete`.

**`unwrittenByLocale`** is a top-level array carrying the keys behind each locale's `unwritten` count: `{ "locale", "file", "keys": [...] }`, plus an `unusable` field holding the read or parse error when the target file itself could not be read.

**`skippedKeys`** counts keys that are never sent for translation: Laravel pipe-pluralization values (`|{n}`, `|[n,m]`, `|[n,*]`), which round-trip byte-verbatim via reconstruct, and keys matched by a bucket's [`exclude_keys`](#keys-that-are-never-translated). Included in `totalKeys`. **`skippedByReason`** breaks the count down by reason: `pipe_pluralization`, `excluded_key` and `json_schema` (a top-level `$schema` in JSON). The text report names the reasons after the count, e.g. `Source: en (142 keys, 1 skipped (exclude_keys))`.

**JSON output contract.** The field set above is stable within a major version. `coverage` is an integer 0-100. The success payload is written to **stdout** so `deepl sync status --format json > status.json` captures it in a parseable file; diagnostic logs remain on stderr. On failure, `--format json` emits the nested error envelope `{"ok":false,"error":{"code":"...","message":"...","suggestion":"..."},"exitCode":N}` to **stdout** as well — the envelope is the command's result in the failure case, and the non-zero exit code is the failure signal — so a consumer parses one stream in both cases. `error.code` matches the error class name (e.g. `ConfigError`). The same stdout/stderr split applies to `deepl sync validate --format json` and `deepl sync audit --format json`.

**Casing.** CLI JSON output uses `camelCase`. The on-disk lockfile and config use `snake_case`. This split is deliberate — JSON is a consumer contract, files are authored configuration.

### `deepl sync validate`

Check translations for placeholder integrity, format string consistency, and common errors.

```bash
deepl sync validate [OPTIONS]
```

**Options:**

| Flag | Description |
|------|-------------|
| `--locale <langs>` | Validate specific locales only |
| `--format <fmt>` | Output format: `text` (default), `json` |
| `--sync-config <path>` | Path to `.deepl-sync.yaml` (default: auto-detect) |

**Example output:**

```
$ deepl sync validate
Checked 4 translations

  ERROR  de/greeting: Missing placeholders in translation: {name}
  WARN  de/bye: Translation is identical to source text

1 error(s), 1 warning(s)
```

One line per issue, `ERROR` or `WARN` followed by `<locale>/<key>` and the check's message. A run with no issues prints the header and `All translations passed validation.` Any error-severity issue exits **8** (`CheckFailed`); warnings alone still exit 0.

**JSON output** (`--format json`) carries `totalChecked`, `passed`, `warnings`, `errors`, and an `issues` array whose entries hold `key`, `source`, `translation`, `severity`, `locale`, `file`, and a nested `issues` array of `{ check, severity, message, details }`.

**Checks performed:**

- Named placeholders present in translation (e.g., `{name}`, `{{count}}`, `%{user}`)
- Format specifiers match source (e.g., `%d`, `%s`, `%@`)
- Every HTML/XML tag in the source is still present in the translation (warning; tag nesting and balance are not checked, and extra tags in the translation are not reported)
- ICU message syntax valid (plurals, selects)
- No untranslated strings copied verbatim from source
- Length ratio warnings (translation >150% of source length)

Key-level completeness is **not** a validate check: a target file missing keys the lock file claims is reported by `deepl sync status` as `unwritten` (see [A string added after the first sync](#a-string-added-after-the-first-sync)), not here. Validate compares source/translation pairs it can actually see.

### `deepl sync export`

Export source strings to XLIFF 1.2 for handoff to CAT tools or human translators.

```bash
deepl sync export [OPTIONS]
```

**Options:**

| Flag | Description |
|------|-------------|
| `--locale <langs>` | Export for specific locales only |
| `--output <path>` | Write to file instead of stdout |
| `--overwrite` | Overwrite `--output` if it already exists (default: refuse to clobber) |
| `--format <fmt>` | Output format: `text` (default), `json`. Success output is always XLIFF 1.2; `json` affects the **error** envelope on stdout so script consumers can parse failure shape uniformly with other sync subcommands |
| `--sync-config <path>` | Path to `.deepl-sync.yaml` (default: auto-detect) |

Without `--overwrite`, `deepl sync export --output` refuses to write over an existing file and exits 6 (ValidationError). Pass `--overwrite` to re-export:

```bash
deepl sync export --output strings.xlf --overwrite
```

### `deepl sync resolve`

Auto-resolve git merge conflicts in `.deepl-sync.lock`. For each conflict region, the resolver parses both sides as JSON and merges at the per-key level: when both sides have valid JSON and define a translation entry for the same key, it takes the newer translation by `translated_at` timestamp. Keys present on only one side are carried through as-is.

```bash
deepl sync resolve [OPTIONS]
```

**Options:**

| Flag | Description |
|------|-------------|
| `--format <fmt>` | Output format: `text` (default), `json` |
| `--dry-run` | Print the per-entry decision report without writing the lockfile |
| `--break-lock` | Take the sync lock even when `.deepl-sync.lock.pidfile` names a process that looks alive. Unsafe if that sync really is running -- see [Concurrent sync](#concurrent-sync) |
| `--sync-config <path>` | Path to `.deepl-sync.yaml` (default: auto-detect) |

**Output.** The resolver emits a per-entry report: one line per decision, plus a summary. Each line names the lockfile and the path of the entry inside the conflicted region, the outcome, and the reason. Outcomes are `kept ours` / `kept theirs` (typically with the winning `translated_at` timestamp), `only present in theirs`, `kept ours: scalar conflict, defaulting to ours`, and `UNRESOLVED` for a region it could not decide. Example:

```
Resolved .deepl-sync.lock:de (kept theirs: newer translated_at 2026-04-20T08:12:03Z)
Resolved .deepl-sync.lock:fr (kept ours: newer translated_at 2026-04-20T09:33:15Z)
WARN  .deepl-sync.lock:<conflict-region> — parse-error fallback used, JSON.parse failed on "{\"t...": Unexpected token }
Resolved 3 conflicts (1 theirs, 1 ours, 1 length-heuristic). Run "deepl sync" to fill any gaps.
```

**The tie-break arbitrates a whole translation, never its fields.** A conflicting pair is arbitrated as one unit whenever *either* side looks like a translation, so the resolver cannot emit a translation whose fields come from both sides — the failure the one-line format described under [`.deepl-sync.lock`](#deepl-synclock) exists to prevent. That matters because `translated_at` is not guaranteed to be there: nothing validates it on read, and `human_reviewed` is only ever set by hand, so a hand-edited entry can be missing it. Each case is decided explicitly and named in the report:

| Both sides | Kept | Reported as |
|------------|------|-------------|
| Different `translated_at` | The later one | `kept ours/theirs: newer translated_at <stamp>` |
| The same `translated_at` | Ours | `kept ours: same translated_at <stamp> on both sides` |
| Only one has `translated_at` | The side that has it | `kept ours/theirs: <other side> had no translated_at` |
| Neither has one | Ours | `kept ours: neither side had translated_at` |

A `translated_at` that is not a string counts as absent rather than being compared against an ISO timestamp.

**Region terminators.** A conflict region that sits inside an object is a sequence of members, and unless it is the last one it ends with a comma joining it to the member that follows. The resolver takes that comma off before parsing the region and puts it back afterwards — without this, every region but the last failed to parse and fell to the length heuristic below, so the documented `translated_at` tie-break never ran. When the two sides *disagree* on whether the region ends a member list — one side deleted what the other modified — no terminator can be correct for both, so the region falls to the heuristic rather than risk emitting invalid JSON.

**Canonical output.** Resolving rebuilds each merged region, so the resolved lockfile is written back in the canonical format described under [`.deepl-sync.lock`](#deepl-synclock) rather than with the resolver's own indentation. Committing a resolved lockfile therefore cannot leave translations expanded across lines for the next merge to recombine.

**Fallback behavior.** When `JSON.parse` fails on a conflict fragment (e.g., conflict markers landed mid-entry and split the JSON), the resolver falls back to a length-heuristic: the longer side wins. This is now **loud** — it logs a `WARN` line naming the file + conflict region with the truncated parse error, and the decision is tagged `length-heuristic` in the report. Earlier releases ran this heuristic silently, making auto-resolve a data-loss risk the user could not audit without a diff against git history. Inspect any `length-heuristic` entries and consider resolving them by hand.

**Dry-run.** `--dry-run` runs the full decision pipeline and prints the per-entry report without touching the lockfile. Use it to preview what `sync resolve` would do, especially when the report includes `length-heuristic` fallback warnings.

**Concurrency.** `sync resolve` takes the process lock described under [Concurrent sync](#concurrent-sync), `--dry-run` included, and exits 7 while another sync holds it. Without the lock a resolve landing mid-sync was erased: the running sync had already read the pre-merge lockfile and overwrote the merged one when it finished, both steps at exit 0. The resolved lockfile is written by rename, so an interrupted resolve leaves the previous lockfile rather than a truncated one — a truncated lockfile reads as corrupt and costs a full re-translation.

After resolving, run `deepl sync` to fill any translation gaps.

### Watch Mode (`deepl sync --watch`)

Keeps `deepl sync` running and re-syncs whenever a tracked source file changes. Useful during active translation authoring to shorten the feedback loop between edit and translated-output.

```bash
# Default debounce is 500ms: successive writes within this window coalesce into one sync.
deepl sync --watch

# Tighten to 100ms for very snappy feedback, or loosen when editors write in multiple bursts.
deepl sync --watch --debounce 1000

# Preview-only: watch for changes but don't touch the API or target files.
deepl sync --watch --dry-run
```

**Lifecycle.** The command runs until it receives `SIGINT` (Ctrl+C) or `SIGTERM`. On either signal the in-flight sync terminates gracefully after its current locale iteration completes, any `.deepl.bak` files created by that cycle are cleaned up, the file watcher is closed, and the process exits with code 0. Ctrl+C never leaves `.deepl.bak` siblings orphaned in the workspace.

**Event coalescing.** Only one sync runs at a time. If more file-change events arrive while a sync is in flight, they are coalesced into a **single** follow-up run that starts after the current sync completes — no matter how many bursts of edits fired in between. Earlier releases silently dropped these in-flight events, which could leave the final edit of a burst unsynced until the user triggered another change manually.

**Stale `.deepl.bak` sweep.** On startup, the watcher sweeps for `.deepl.bak` siblings older than 5 minutes (files with any other suffix, including plain `.bak`, are never touched). The sweep only ever deletes: no target file is ever created or overwritten from a backup. Target writes go through an atomic write-then-rename, so a watcher killed mid-translation cannot leave a truncated or zero-length target that would need restoring. The sweep is scoped to the directories implied by each bucket's `include` globs; a glob that begins with a wildcard (`**/en.json`, `*.json`) has no literal directory prefix to scope to and is skipped, so a bucket configured that way may accumulate `.deepl.bak` files. Run with `--verbose` to see when a glob is skipped for this reason.

**Age is not the only condition.** A stale backup is deleted only when the file beside it already holds the same bytes. A run that reaches its end unlinks its own backups, so a backup still on disk is from a run that did not — and there it holds the only surviving copy of whatever that run had already overwritten. One whose target has diverged is kept however old it is, and reported once per sweep:

```
Keeping 1 leftover backup file whose content is not in the file beside it:
locales/de.json.deepl.bak. It is from a run that did not finish, so it may
hold the only copy of translations that run overwrote. Compare it with the
file it backs up before removing it; it is not swept while the two differ.
```

Retention is bounded at one file per target, because the backup's name is derived from the target's. `bak_sweep_max_age_seconds` sets how long a redundant backup is left on disk; it does not set a deadline for recovering a crashed run.

**Scope.** Watched paths are the `buckets.*.include` globs from `.deepl-sync.yaml`, plus `.deepl-sync.yaml` itself. When `.deepl-sync.yaml` changes, the config is reloaded from disk before the next sync cycle runs — YAML values like bucket definitions, `formality`, `glossary`, and `model_type` are picked up without restarting the watcher. Sending `SIGHUP` (`kill -HUP <pid>`) also force-reloads the config immediately, without waiting for a file-change event. Watch mode does not cross-talk with the separate `deepl watch` command (which is for translating individual plain-text files).

**Flag interactions.** `--watch` does not combine with `--frozen`/`--ci` (frozen mode is for one-shot CI drift detection; it would be meaningless in a long-running loop). This is now enforced at CLI parsing: `deepl sync --frozen --watch` exits immediately with a `ValidationError` (code 6). Use one or the other. CLI flags such as `--locale`, `--dry-run`, `--formality`, and `--glossary` are baked into the session at invocation and do **not** change between sync cycles — to use different flag values you must restart the watcher. Only the YAML config values reload on a config-file change.

### `deepl sync audit`

Analyze the lock file for terminology inconsistencies -- cases where the same source text has been translated differently. "Audit" here is translation-consistency (term divergence across locales), not security audit in the `npm audit` sense.

```bash
deepl sync audit [OPTIONS]
```

> Prior to the 1.1.0 release this subcommand was prototyped as `glossary-report`; it never shipped in a tagged release under that name. The old name now errors out with a pointer at `audit`; no alias is kept.

**Options:**

| Flag | Description |
|------|-------------|
| `--format <fmt>` | Output format: `text` (default), `json` |
| `--sync-config <path>` | Path to `.deepl-sync.yaml` (default: auto-detect) |

**Sample JSON output:**

```json
{
  "totalTerms": 1,
  "inconsistencies": [
    {
      "sourceText": "Dashboard",
      "locale": "de",
      "translations": ["Armaturenbrett", "Dashboard"],
      "files": ["locales/en/common.json", "locales/en/admin.json"]
    }
  ],
  "missingTargets": []
}
```

`translations` contains the real translated text read from target files. If a target file is missing, the content hash falls back in its place so the divergence is still visible.

### `deepl sync push`

Push local translations to a TMS for collaborative editing and human review.

```bash
deepl sync push [OPTIONS]
```

**Options:**

| Flag | Description |
|------|-------------|
| `--locale <langs>` | Push specific locales only |
| `--format <fmt>` | Output format: `text` (default), `json` |
| `--sync-config <path>` | Path to `.deepl-sync.yaml` (default: auto-detect) |

**A key with no translation yet is not pushed.** Push reads each target file and uploads the translation it holds. A bilingual target file (see [Bilingual formats: PO and XLIFF](#bilingual-formats-po-and-xliff)) lists every key the source has, translated or not, so pushing such a key would upload its source text as the locale's translation and make the TMS the authority for it -- a later `pull` would then write English into the target file. Those keys are skipped and reported under the `untranslated` reason, with the pushed count reflecting only what was actually sent. A PO entry flagged `#, fuzzy`, and an XLIFF unit whose review `state` says the translation is not finished, are skipped too, under `needs_review`: they have a translation, but one their own toolchain will not ship (see [Bilingual formats](#bilingual-formats-po-and-xliff)). For a monolingual format nothing is skipped on this account: every key the target file lists has a value.

Two further reasons can appear in the `(N skipped: …)` summary for either command: `no_matches`, when a bucket's source file yielded no keys for that locale, and `pipe_pluralization`, for Laravel pipe-pluralization values (`|{n}`, `|[n,m]`, `|[n,*]`), which are never sent to a TMS -- one exported string cannot fill their branches, the same reason `plural_entry` exists for gettext and Android plurals. `push` also reports `excluded_key` for keys matched by a bucket's [`exclude_keys`](#keys-that-are-never-translated) and `json_schema` for a top-level JSON `$schema`, neither of which is ever sent to a TMS.

### `deepl sync pull`

Pull approved translations from a TMS back into local files.

```bash
deepl sync pull [OPTIONS]
```

**Options:**

| Flag | Description |
|------|-------------|
| `--locale <langs>` | Pull specific locales only |
| `--format <fmt>` | Output format: `text` (default), `json` |
| `--sync-config <path>` | Path to `.deepl-sync.yaml` (default: auto-detect) |
| `--dry-run` | Preview what the pull would change without writing any file |
| `--break-lock` | Take the sync lock even when `.deepl-sync.lock.pidfile` names a process that looks alive. Unsafe if that sync really is running -- see [Concurrent sync](#concurrent-sync) |

Each target locale's approved dictionary is fetched exactly once per `sync pull` run (one GET per locale from the TMS export endpoint), then applied to every matching source file locally. Projects with many source files per bucket do not multiply wire bytes by the source-file count.

**The TMS wins, and pull says how often it did.** For a key the export carries, the TMS value replaces whatever the target file holds -- there is no timestamp on either side to compare, so "which is newer" is not a question the CLI can answer. That is the intended direction of `pull` (the export is the reviewed copy), but it means a hand edit made locally since the last push is overwritten. Pull therefore reports the count of existing local translations it replaced, and `--verbose` names each key and file. Run `deepl sync pull --dry-run` first to see that count -- and, with `--verbose`, the exact keys -- before anything is written. `--dry-run` writes neither target files nor `.deepl-sync.lock`; the JSON output carries `replaced` and `dryRun` alongside `pulled`.

**A key with no translation anywhere is left out.** When the export omits a key and the target file has no value for it either, the key is omitted from the reconstructed target rather than filled in with the source string. Writing the source text would put the source language in the target file and record it in the lockfile as translated, which no later run revisits. An empty string counts as a translation and is preserved.

**Pull does not claim human review.** The export endpoint returns `{ "key": "value" }` with no per-entry review flag, so pulled entries are recorded with `status: translated` and **no** `review_status`, meaning "unknown". Earlier releases stamped `review_status: human_reviewed` on every pulled key, asserting a review the CLI had not verified and the response did not describe.

**A plural entry is left as it stands.** The export carries one string per key, which cannot fill a plural entry's forms (gettext `msgstr[N]`, an Android `<plurals>` element). Such a key is skipped under the `plural_entry` reason, is not counted as pulled or replaced, and no lockfile entry is recorded for it — see [A plural entry carried forward](#a-plural-entry-carried-forward).

**A target file another sync configuration also writes is left untouched.** A pull rebuilds the target from this configuration's own source keys, so it would delete any key the file holds that this configuration does not account for. When a `.deepl-sync.lock` above that file — belonging to another configuration — records those keys for the same locale, the locale is skipped under the `shared_target` reason with a warning naming that lockfile, nothing is written and nothing is recorded. See [Two configurations writing one file](#two-configurations-writing-one-file).

**A target file that cannot be read is left untouched.** Pull reads the existing target file so it can keep translations the export does not carry. If that file cannot be opened, cannot be parsed, or cannot be keyed unambiguously, the locale is skipped with a warning naming the file and the reason, and the file is not written — under the `key_collision` reason when keys collide (see [Key separators and colliding keys](#key-separators-and-colliding-keys)), which has its own remediation, and `unusable_target` otherwise. Pull deliberately does not fall back to reconstructing it from the source file in either case: that would replace the whole file with just the keys the export happened to carry. Only a file that is genuinely not there yet takes that fallback. See [A target file that cannot be read](#a-target-file-that-cannot-be-read).

**Key-count limit:** The pull response is capped at **50,000 keys** (`MAX_PULL_KEY_COUNT`). Responses exceeding this limit are rejected with a `ValidationError` before any data is written. If your TMS project exceeds this threshold, partition the export by locale or paginate the pull on the TMS side before invoking `deepl sync pull`.

**Note:** `push` and `pull` require a TMS that implements the REST contract documented above. They are optional -- `deepl sync` works entirely locally with just the DeepL Translation API.

## Stability & deprecation

`deepl sync` has a stable public surface as of 2.0.0. This section records the commitment that governs how public subcommand and flag renames are delivered, so downstream users can rely on a predictable upgrade cadence.

- **Public renames ship with a deprecated alias.** Any rename of a documented subcommand or flag keeps the predecessor as a working alias for one minor release, and the alias emits a stderr deprecation warning naming the replacement.
- **Aliases are removed at the next major.** A deprecated alias introduced in `1.x` is removed at the `2.0` cut; it is never silently slipped into a later `1.x`.
- **Internal tooling is exempt.** Hidden commands and operator-only helpers (e.g., the hidden `_describe --format json` command for QA harness drift detection) are not part of the public surface. Renaming or removing them requires no alias, no deprecation warning, no CHANGELOG entry, and no API.md update.
- **Every rename pins a commander-tree snapshot.** Renames are guarded by the snapshot test at `tests/unit/cli/register-sync.commander-snapshot.test.ts`, which fails loudly if a subcommand or flag changes shape without the rename being intentional.
- **CHANGELOG discipline.** Renames record the alias under `Deprecated` when introduced and under `Removed` when the alias is dropped at the major cut.

### Worked example

`deepl sync init` accepted `--source-lang` and `--target-langs` as deprecated aliases for `--source-locale` and `--target-locales` throughout `1.x`; both emitted a stderr deprecation warning pointing at the replacement flag. Per the policy above, the aliases were removed at the `2.0` cut — since `2.0.0` they fail as unknown options. See the [`deepl sync init`](#deepl-sync-init) section for the current accepted synopsis.

## CI/CD Integration

### GitHub Actions

```yaml
name: i18n Sync Check
on: [pull_request]

jobs:
  check-translations:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm install -g @deepl/cli
      - name: Check translations are up to date
        run: deepl sync --frozen
```

The `--frozen` flag causes the sync engine to exit with code 10 if any translations are missing or outdated. It performs the drift check entirely from `.deepl-sync.lock` and the target files, issues no API requests and needs no API key, so the job has no secret to configure and runs the same for a pull request from a fork, where `secrets` are empty. `deepl sync --dry-run`, `sync status`, `sync validate` and `sync audit` need no key either.

### GitHub Actions (auto-sync)

```yaml
name: i18n Auto-Sync
on:
  push:
    branches: [main]
    paths:
      - "locales/en/**"

jobs:
  sync-translations:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm install -g @deepl/cli
      - name: Sync and commit translations
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "github-actions[bot]@users.noreply.github.com"
          deepl sync --auto-commit
          git push
        env:
          DEEPL_API_KEY: ${{ secrets.DEEPL_API_KEY }}
```

The `--auto-commit` flag stages translated files and the lock file (when updated), then creates a commit automatically. All `git` invocations run in the project root resolved from `.deepl-sync.yaml`, not the caller's current working directory.

**Preflight checks.** Before staging or committing, `deepl sync --auto-commit` refuses to proceed with a `ValidationError` (exit code 6) when any of the following are true:

1. **Dirty working tree with unrelated modifications.** `git status --porcelain` lists paths outside the translation-target-files set (the written locale files plus `.deepl-sync.lock` when it was updated). Commit or stash the unrelated changes, then re-run.
2. **A rebase, merge, or cherry-pick is in progress.** `.git/rebase-apply`, `.git/rebase-merge`, `.git/MERGE_HEAD`, or `.git/CHERRY_PICK_HEAD` exists. Complete or abort the operation first (`git rebase --abort`, `git merge --abort`, `git cherry-pick --abort`).
3. **HEAD is detached.** `git symbolic-ref -q HEAD` fails. Check out a branch (`git checkout <branch>`) before auto-committing.
4. **Pre-existing staged changes unrelated to this sync.** These appear the same as #1 in `git status --porcelain` output and are rejected for the same reason — the chore(i18n) commit would otherwise bundle them.

The `.deepl-sync.lock` file is only staged when this sync run actually wrote an updated lockfile; a no-op sync (all locales current) will not stage or commit.

**Combined with `--watch`.** `deepl sync --watch --auto-commit` commits on **every successful sync cycle**, not only the initial pre-watch sync. Each commit is gated by the same preflight checks listed above (clean tree, on a branch, not mid-rebase/merge/cherry-pick). If preflight fails for a given cycle, that cycle throws and the watcher logs the error; subsequent cycles report the same refusal until the tree is clean again, at which point the pending translations are committed — including any left behind by an earlier refused cycle. A cycle with nothing to commit is silent.

### GitLab CI

```yaml
i18n-check:
  stage: test
  image: node:24
  script:
    - npm install -g @deepl/cli
    - deepl sync --frozen
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
```

### Pre-commit Hook

```bash
# Install a pre-commit hook that runs `deepl sync validate`
deepl hooks install pre-commit

# Or add to your .pre-commit-config.yaml
# - repo: local
#   hooks:
#     - id: deepl-sync-check
#       name: Check i18n translations
#       entry: deepl sync --frozen
#       language: system
#       pass_filenames: false
```

## Troubleshooting

### Is translation memory actually being applied?

If translated output does not reuse known TM entries, work through these checks in order:

1. **Verify TM is active for the run.** Confirm `translation.translation_memory` is set in `.deepl-sync.yaml` (or in the per-locale override that applies). `deepl sync` does not expose `--translation-memory` on the command line; the only source of truth is the YAML config. If you pass `--sync-config <path>`, double-check you are editing the file the sync actually loads. Resolution failures — unknown TM name, wrong pair — surface as `ConfigError` with exit code 7 before any translation happens.

2. **Confirm override precedence.** When the same locale has both a top-level `translation.translation_memory` and a `translation.locale_overrides.<locale>.translation_memory`, the per-locale override wins. The same precedence applies to `translation_memory_threshold`: the per-locale override wins when set, otherwise the top-level threshold is used, otherwise the API default of 75 is applied at the client layer. A locale absent from `locale_overrides` inherits the top-level TM, and so does a locale whose override sets `translation_memory: ""`; there is no per-locale way to turn TM off.

3. **Check threshold propagation.** The YAML value flows through `SyncTranslationSettings` into the per-locale `TranslationOptions` and is sent as `translation_memory_threshold` on each translate request. If `translation_memory_threshold` is invalid (non-integer or outside 0–100), `deepl sync` exits 7 (ConfigError) with the offending key path before any API call. A threshold set without `translation_memory` is silently inert — there is no TM to match against. Raising the threshold tightens match strictness: a call that reuses TM text at threshold 75 may fall back to fresh MT at threshold 95.

### "No .deepl-sync.yaml found"

Run `deepl sync init` to create the config file, or create one manually in your project root.

### "0 strings to translate" on first run

Check that your `include` patterns in `.deepl-sync.yaml` actually match files. Use `deepl sync status` to verify file detection.

### Target files not appearing

Ensure your `target_locales` are set and that the target file path conventions match your framework. For example, if your source is `locales/en.json`, the German target would be `locales/de.json`.

For formats where the source locale is not in the source file path (Android XML, XLIFF), you must set `target_path_pattern` in the bucket config. For example:

```yaml
android_xml:
  include:
    - "res/values/strings.xml"
  target_path_pattern: "res/values-{locale}/strings.xml"
```

Without `target_path_pattern`, the sync engine cannot determine where to write target files for these formats.

### Merge conflicts in `.deepl-sync.lock`

Run `deepl sync resolve` to auto-resolve by taking the newer translation for each conflicting entry. Then run `deepl sync` to fill any gaps.

### "Sync drift detected" in CI (exit code 10)

The `--frozen` flag found missing or outdated translations. Run `deepl sync` locally, commit the updated files, and push again.

### Placeholders broken in translation

Run `deepl sync validate` to detect placeholder issues. Consider adding a glossary for domain-specific placeholders.

The sync engine automatically preserves these placeholder formats during translation:
- Simple variables: `{name}`, `{{count}}`, `${userId}`
- Printf-style: `%s`, `%d`, `%1$s`, `%2$d`
- ICU MessageFormat: `{count, plural, one {# item} other {# items}}` — structural keywords (`plural`, `select`, `selectordinal`, `one`, `other`, `few`, `many`, `zero`, `two`) and variable names are preserved; only leaf text is translated. Nested ICU (e.g., select inside plural) is supported, as are several blocks in one message (`You have {n, plural, ...} and {m, plural, ...} waiting.`) and prose between them. A message containing a block that will not parse is left untouched rather than partly protected.

### Rate limiting (HTTP 429)

The sync engine respects `Retry-After` headers and uses exponential backoff. Reduce `--concurrency` if you hit rate limits frequently.

### Partial failures

Each target locale translates independently. If the API returns a transient error (e.g., HTTP 5xx) for one locale after retries are exhausted, the sync continues with the other locales and records the failure in the per-file result. The successful locales keep their written target files and lockfile entries; the failed locale's target file is not written. Re-running `deepl sync` resumes only the locales that failed. Authentication failures (401/403) abort the entire run, since the same credential is used across every locale.

### Large projects with many strings

- Pass `--locale` to restrict a sync run to one language at a time
- Increase `--concurrency` for faster parallel processing (default: 5)
- The lockfile ensures only changed strings are sent, keeping subsequent syncs fast

## Exit Codes

| Code | Meaning |
|------|---------|
| 0 | Success -- all translations up to date |
| 1 | General error -- unclassified failure (inspect stderr) |
| 2 | Authentication error -- API key missing or rejected; aborts the whole run, since every locale shares the credential |
| 3 | Rate limit exceeded -- retryable |
| 4 | Quota exceeded -- the DeepL account's character limit is reached (HTTP 456) |
| 5 | Network error -- DeepL API or TMS unreachable (connection refused, DNS failure, timeout); retryable |
| 6 | Invalid input -- bad arguments or unsupported format |
| 7 | Config error -- invalid or missing `.deepl-sync.yaml` |
| 8 | Validation failed -- `deepl sync validate` found issues |
| 10 | Sync drift detected -- `--frozen` found missing/outdated translations |
| 11 | Sync conflict -- `sync resolve` could not auto-resolve lockfile conflicts |
| 12 | Partial sync failure -- one or more locales failed, others succeeded; retry with `--locale <failed>` |

See [API.md Exit Codes appendix](API.md#exit-codes) for detailed per-code descriptions, triggering commands, and shell-handling examples across every `deepl` command.

## Further Reading

- [API Reference](./API.md#sync) -- complete command and flag reference
- [Example: Basic Sync](../examples/22-sync-basic.sh) -- walkthrough of a typical sync workflow
- [Example: CI/CD Sync](../examples/23-sync-ci.sh) -- using sync in automated pipelines
- [CHANGELOG](../CHANGELOG.md) -- release history
