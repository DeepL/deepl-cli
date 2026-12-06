import * as fs from 'fs';
import * as path from 'path';
import fg from 'fast-glob';
import {
  FormatDepthExceededError,
  FormatKeyCollisionError,
  type ExtractedEntry,
  type FormatParser,
  type FormatRegistry,
} from '../formats/index.js';
import type { ResolvedSyncConfig } from './sync-config.js';
import type { SyncBucketConfig } from './types.js';
import { resolveSyncLimits } from './types.js';
import { assertPathWithinRoot, resolveTargetPath } from './sync-utils.js';
import { Logger } from '../utils/logger.js';
import { ValidationError } from '../utils/errors.js';
import { sanitizeForTerminal } from '../utils/control-chars.js';
import {
  compileKeyMatcher,
  tagExcludedEntries,
  withKeyExclusions,
} from './sync-key-exclusions.js';
import { isFormatJsExtraction } from '../formats/formatjs.js';

export interface WalkedBucketFile {
  bucket: string;
  bucketConfig: SyncBucketConfig;
  parser: FormatParser;
  sourceFile: string;
  relPath: string;
  content: string;
  /** Translatable entries — extract output with skipped entries removed. */
  entries: ExtractedEntry[];
  /**
   * Entries tagged with `metadata.skipped`: by the parser (the Laravel
   * pipe-pluralization gate, a top-level JSON `$schema`) or by the bucket's
   * `exclude_keys`. Never enters the
   * translation batch. Surfaced so `sync status` can count the skips.
   */
  skippedEntries: ExtractedEntry[];
  isMultiLocale: boolean;
}

export interface BucketFileCacheEntry {
  content: string;
  entries: ExtractedEntry[];
}

/**
 * Split raw extract output into translatable `entries` and `skippedEntries`
 * tagged with `metadata.skipped` (flush on emit, drop on delete — skipped
 * entries round-trip verbatim via reconstruct but never enter a batch or TMS
 * payload). This is the sole supported filter for the skip metadata contract;
 * callers that run `parser.extract(...)` inline outside `walkBuckets` must
 * re-apply this partition before forwarding entries downstream.
 */
export function partitionEntries(all: ExtractedEntry[]): {
  entries: ExtractedEntry[];
  skippedEntries: ExtractedEntry[];
} {
  const entries: ExtractedEntry[] = [];
  const skippedEntries: ExtractedEntry[] = [];
  for (const e of all) {
    if (e.metadata && 'skipped' in e.metadata) {
      skippedEntries.push(e);
    } else {
      entries.push(e);
    }
  }
  return { entries, skippedEntries };
}

/**
 * Extract translatable entries from `content` using `parser`, with skip-metadata
 * partition applied. A raw `parser.extract(...)` on a target-file read outside
 * `walkBuckets` must drop skipped entries before feeding them into diff /
 * translation / glossary-audit paths. Use this instead of calling
 * `parser.extract(...)` directly at any walkBuckets-consumer site that
 * operates on target-file content.
 */
export function extractTranslatable(
  parser: FormatParser,
  content: string,
  locale?: string
): ExtractedEntry[] {
  const raw =
    parser.multiLocale && locale
      ? parser.extract(content, locale)
      : parser.extract(content);
  return partitionEntries(raw).entries;
}

/**
 * The translations `content` — a *target*-file read — already holds, keyed the
 * way `extract` keys them.
 *
 * Never build this map from `extract(...).value`. A bilingual format carries
 * both sides in one file and reports the SOURCE text as `value`, so that map
 * hands the source string back as though it were the translation: `sync`
 * carries English into `msgstr`, `sync push` uploads English as the locale's
 * translation, and `sync validate` compares the source against itself. Parsers
 * that need it override the read via `extractTranslations`; for the rest
 * `value` already is the translation.
 */
export function extractExistingTranslations(
  parser: FormatParser,
  content: string,
  locale?: string
): Map<string, string> {
  if (parser.extractTranslations) {
    return parser.extractTranslations(
      content,
      parser.multiLocale ? locale : undefined
    );
  }
  return new Map(
    extractTranslatable(parser, content, locale).map((e) => [e.key, e.value])
  );
}

// Cache of already-read+parsed bucket source files, keyed by absolute path.
// Populated opportunistically by the template-pattern prep pass in sync-service
// so walkBuckets can skip re-reading the same files on the main translation loop.
export type BucketFileCache = Map<string, BucketFileCacheEntry>;

export interface WalkBucketsOptions {
  strictParser?: boolean;
  fileCache?: BucketFileCache;
}

/**
 * Refuse a bucket in which two source files resolve to the same target path.
 *
 * `target_path_pattern` need not contain `{basename}`, so `out/{locale}.json`
 * makes every source file in the bucket claim one target. Each file's
 * `reconstruct` is handed only its own keys and treats that list as the complete
 * key set, so the files delete each other's translations; `unwrittenKeys`
 * inspects only the string the current file produced, so the loser is still
 * recorded `translated`. Every later run re-translates, re-bills and re-loses the
 * same keys against a target that can never be complete.
 *
 * Checked against every configured locale, not just the ones a filtered run
 * would touch: the collision is a property of the configuration. A file whose
 * target path does not resolve for a locale is left to the run's own
 * per-locale reporting rather than being turned into a config error here.
 *
 * Multi-locale (bilingual) parsers are exempt: they write back to the source
 * file, so each file is its own target and a collision cannot arise.
 */
function assertDistinctTargetPaths(
  bucket: string,
  sourceFiles: readonly string[],
  config: ResolvedSyncConfig,
  targetPathPattern: string | undefined
): void {
  if (sourceFiles.length < 2) return;

  for (const locale of config.target_locales) {
    const owners = new Map<string, string>();
    for (const sourceFile of sourceFiles) {
      const relPath = path.relative(config.projectRoot, sourceFile);
      let targetRelPath: string;
      try {
        targetRelPath = resolveTargetPath(
          relPath,
          config.source_locale,
          locale,
          targetPathPattern
        );
      } catch {
        continue;
      }
      const previous = owners.get(targetRelPath);
      if (previous !== undefined) {
        throw new ValidationError(
          `Bucket "${bucket}": source files "${previous}" and "${relPath}" both resolve to the target path ` +
            `"${targetRelPath}" for locale "${locale}". Each would overwrite the other's translations, and ` +
            `every later sync would re-translate and re-bill the keys it had just lost.`,
          `Remove target_path_pattern so each source file's own path is used ("${previous}" -> its own ` +
            `${locale} sibling), or split these sources into separate buckets. Note that {basename} is the ` +
            `source file's name only, so it does not separate files that share a name in different directories.`
        );
      }
      owners.set(targetRelPath, relPath);
    }
  }
}

// Configurations already told this process that a json bucket holds FormatJS
// extraction output; a watch session walks the buckets on every pass.
const formatJsHinted = new Set<string>();

/**
 * Point a `json` bucket over `formatjs extract` output at the `formatjs`
 * format: the json format translates every string, descriptions included.
 */
function hintFormatJs(
  config: ResolvedSyncConfig,
  bucket: string,
  relPath: string,
  content: string
): void {
  const id = `${config.configPath}\0${bucket}`;
  if (formatJsHinted.has(id) || !isFormatJsExtraction(content)) return;
  formatJsHinted.add(id);
  Logger.warn(
    `Bucket "${sanitizeForTerminal(bucket)}": ${sanitizeForTerminal(relPath)} is formatjs extract output, so the json format translates each description as well. ` +
      'Rename the bucket to "formatjs" to translate only defaultMessage and send each description as context.'
  );
}

export async function* walkBuckets(
  config: ResolvedSyncConfig,
  registry: FormatRegistry,
  opts: WalkBucketsOptions = {}
): AsyncIterable<WalkedBucketFile> {
  const limits = resolveSyncLimits(config);

  for (const [bucket, bucketConfig] of Object.entries(config.buckets)) {
    const registeredParser = registry.getParserByFormatKey(bucket);
    if (!registeredParser) {
      if (opts.strictParser) {
        throw new ValidationError(`No parser for format "${bucket}"`);
      }
      continue;
    }

    // Any parser that walks its tree recursively gets a copy bounded to
    // sync.limits.max_depth; the rest are used as registered. Applying it
    // unconditionally, rather than only when the user overrode the default,
    // keeps the configured limit meaningful for parsers whose own default is a
    // looser stack-safety ceiling than sync's policy.
    //
    // The parser handed on is also wrapped with the bucket's exclude_keys, so
    // every target read made through it partitions the same keys out.
    const parser: FormatParser = withKeyExclusions(
      registeredParser.withMaxDepth?.(limits.max_depth) ?? registeredParser,
      bucketConfig.exclude_keys
    );
    const excludedKeys = bucketConfig.exclude_keys?.length
      ? compileKeyMatcher(bucketConfig.exclude_keys)
      : undefined;

    const ignorePatterns = [
      ...(bucketConfig.exclude ?? []),
      ...(config.ignore ?? []),
    ];
    const sourceFiles = await fg(bucketConfig.include, {
      cwd: config.projectRoot,
      ignore: ignorePatterns,
      absolute: true,
      followSymbolicLinks: false,
    });

    if (sourceFiles.length === 0) {
      Logger.warn(
        `Bucket "${bucket}": glob pattern matched no files (include: ${bucketConfig.include.join(', ')})`
      );
    }

    if (sourceFiles.length > limits.max_source_files) {
      Logger.warn(
        `Skipping bucket "${bucket}": glob matched ${sourceFiles.length} files, exceeding sync.limits.max_source_files (${limits.max_source_files}). ` +
          `Narrow the include pattern or raise the cap in .deepl-sync.yaml.`
      );
      continue;
    }

    const isMultiLocale = !!parser.multiLocale;

    if (!isMultiLocale) {
      assertDistinctTargetPaths(
        bucket,
        sourceFiles,
        config,
        bucketConfig.target_path_pattern
      );
    }

    for (const sourceFile of sourceFiles) {
      assertPathWithinRoot(sourceFile, config.projectRoot);
      const cached = opts.fileCache?.get(sourceFile);

      // max_file_bytes: pre-read size check avoids loading multi-MiB files
      // into memory just to reject them. Cached reads already happened upstream.
      if (!cached) {
        try {
          const stat = await fs.promises.stat(sourceFile);
          if (stat.size > limits.max_file_bytes) {
            Logger.warn(
              `Skipping ${path.relative(config.projectRoot, sourceFile)}: ` +
                `file size ${stat.size} bytes exceeds sync.limits.max_file_bytes (${limits.max_file_bytes}).`
            );
            continue;
          }
        } catch {
          // fs.stat failures flow through to the readFile which will report a clearer error.
        }
      }

      const content = cached
        ? cached.content
        : await fs.promises.readFile(sourceFile, 'utf-8');

      let rawEntries: ExtractedEntry[];
      try {
        rawEntries = cached
          ? excludedKeys
            ? tagExcludedEntries(cached.entries, excludedKeys)
            : cached.entries
          : isMultiLocale
            ? parser.extract(content, config.source_locale)
            : parser.extract(content);
      } catch (err) {
        if (
          err instanceof FormatDepthExceededError ||
          err instanceof FormatKeyCollisionError
        ) {
          Logger.warn(
            `Skipping ${path.relative(config.projectRoot, sourceFile)}: ${err.message}`
          );
          continue;
        }
        // A RangeError here is a parser that recursed past the stack rather than
        // past a cap it enforces itself. php-parser does this on deeply nested
        // parentheses, from inside parseCode — before php-arrays' own max_depth
        // guard, which walks the AST only once a parse has succeeded. One
        // hostile file must not end the run, discarding the lockfile for work
        // already translated, billed and written.
        if (err instanceof RangeError) {
          Logger.warn(
            `Skipping ${path.relative(config.projectRoot, sourceFile)}: ` +
              `nesting depth exhausted the stack while parsing (${err.message}).`
          );
          continue;
        }

        throw err;
      }

      // max_entries_per_file: enforce post-extract. Caching path is trusted —
      // upstream already ran extract with the same parser, so re-checking is
      // redundant but cheap and keeps the invariant local.
      if (rawEntries.length > limits.max_entries_per_file) {
        Logger.warn(
          `Skipping ${path.relative(config.projectRoot, sourceFile)}: ` +
            `${rawEntries.length} entries exceeds sync.limits.max_entries_per_file (${limits.max_entries_per_file}).`
        );
        continue;
      }

      const { entries, skippedEntries } = partitionEntries(rawEntries);
      const relPath = path.relative(config.projectRoot, sourceFile);
      if (parser.configKey === 'json') {
        hintFormatJs(config, bucket, relPath, content);
      }
      yield {
        bucket,
        bucketConfig,
        parser,
        sourceFile,
        relPath,
        content,
        entries,
        skippedEntries,
        isMultiLocale,
      };
    }
  }
}
