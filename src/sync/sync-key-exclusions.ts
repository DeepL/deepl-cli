import { braceExpand } from 'minimatch';
import { SKIP_REASON_JSON_SCHEMA } from '../formats/json.js';
import type {
  ExtractedEntry,
  FormatParser,
  TranslatedEntry,
} from '../formats/index.js';

export const SKIP_REASON_EXCLUDED_KEY = 'excluded_key';

/**
 * Skip reasons whose entries are written to every target with the source value.
 * A pipe-pluralized Laravel string is skipped too, but left as the template has
 * it, since its forms cannot be rebuilt from one value.
 */
const VERBATIM_SKIP_REASONS: ReadonlySet<string> = new Set([
  SKIP_REASON_EXCLUDED_KEY,
  SKIP_REASON_JSON_SCHEMA,
]);

export type KeyMatcher = (key: string) => boolean;

// Most parsers join nesting levels with `.`; YAML joins them with U+0000 so a
// literal dot can stay inside a key. A `.` in a pattern matches either.
const SEPARATOR = '[.\\u0000]';
const NOT_SEPARATOR = '[^.\\u0000]';

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}

function segmentRegExp(segment: string): string {
  let out = '';
  for (const ch of segment) {
    if (ch === '*') out += `${NOT_SEPARATOR}*`;
    else if (ch === '?') out += NOT_SEPARATOR;
    else out += escapeRegExp(ch);
  }
  return out;
}

/**
 * Compile one brace-free key-path glob. `.` separates segments, `*` and `?`
 * stay within a segment, and a `**` segment spans zero or more segments.
 */
function compileOne(pattern: string): RegExp {
  const segments = pattern.split('.');
  let out = '^';
  let needSeparator = false;
  segments.forEach((segment, index) => {
    const last = index === segments.length - 1;
    if (segment === '**') {
      if (last) {
        out += needSeparator ? `(?:${SEPARATOR}.*)?` : '.*';
      } else {
        out += needSeparator
          ? `${SEPARATOR}(?:.*${SEPARATOR})?`
          : `(?:.*${SEPARATOR})?`;
      }
      needSeparator = false;
      return;
    }
    if (needSeparator) out += SEPARATOR;
    out += segmentRegExp(segment);
    needSeparator = true;
  });
  return new RegExp(out + '$', 's');
}

/**
 * Build a matcher for `exclude_keys`. Patterns are matched against the whole
 * dotted key path the parser reports, so `brand.*` covers `brand.name` but not
 * `brand.logo.alt`, and `**.url` covers a `url` leaf at any depth. Brace groups
 * expand first; their size is bounded at config load.
 */
export function compileKeyMatcher(patterns: readonly string[]): KeyMatcher {
  const regexps = patterns.flatMap((pattern) =>
    braceExpand(pattern).map(compileOne)
  );
  return (key) => regexps.some((re) => re.test(key));
}

function isSkipped(entry: ExtractedEntry): boolean {
  return entry.metadata !== undefined && 'skipped' in entry.metadata;
}

/** Tag every not-yet-skipped entry whose key matches with `excluded_key`. */
export function tagExcludedEntries(
  entries: ExtractedEntry[],
  matcher: KeyMatcher
): ExtractedEntry[] {
  return entries.map((entry) =>
    !isSkipped(entry) && matcher(entry.key)
      ? {
          ...entry,
          metadata: {
            ...entry.metadata,
            skipped: { reason: SKIP_REASON_EXCLUDED_KEY },
          },
        }
      : entry
  );
}

/**
 * A view of `parser` that tags excluded keys on every extract, source or
 * target, so each consumer of the walked parser sees the same partition. A
 * bilingual parser's `extractTranslations` bypasses that partition, so the
 * excluded keys are removed from its map here.
 */
export function withKeyExclusions(
  parser: FormatParser,
  patterns: readonly string[] | undefined
): FormatParser {
  if (!patterns || patterns.length === 0) return parser;
  const matcher = compileKeyMatcher(patterns);
  const extractTranslations = parser.extractTranslations?.bind(parser);
  const extractNeedsReview = parser.extractNeedsReview?.bind(parser);
  const extractContext = parser.extractContext?.bind(parser);
  const wrapped: FormatParser = {
    name: parser.name,
    configKey: parser.configKey,
    extensions: parser.extensions,
    ...(parser.multiLocale !== undefined
      ? { multiLocale: parser.multiLocale }
      : {}),
    ...(parser.sendsEntryContext !== undefined
      ? { sendsEntryContext: parser.sendsEntryContext }
      : {}),
    extract: (content, locale) =>
      tagExcludedEntries(parser.extract(content, locale), matcher),
    reconstruct: (content, entries, locale) =>
      parser.reconstruct(content, entries, locale),
    ...(extractContext ? { extractContext } : {}),
    ...(extractTranslations
      ? {
          extractTranslations: (content: string, locale?: string) => {
            const map = extractTranslations(content, locale);
            for (const key of [...map.keys()]) {
              if (matcher(key)) map.delete(key);
            }
            return map;
          },
        }
      : {}),
    ...(extractNeedsReview ? { extractNeedsReview } : {}),
    ...(parser.withMaxDepth
      ? {
          withMaxDepth: (maxDepth: number) =>
            withKeyExclusions(parser.withMaxDepth!(maxDepth), patterns),
        }
      : {}),
  };
  return wrapped;
}

/** The reason a skipped entry carries, or undefined for a translatable one. */
export function skipReasonOf(entry: ExtractedEntry): string | undefined {
  if (!isSkipped(entry)) return undefined;
  const skipped = entry.metadata!['skipped'];
  if (typeof skipped === 'object' && skipped !== null) {
    const reason = (skipped as Record<string, unknown>)['reason'];
    if (typeof reason === 'string') return reason;
  }
  return undefined;
}

/**
 * Skipped entries a target must carry with the source value, ready to hand to
 * `reconstruct`. Formats whose reconstruct drops keys missing from its entry
 * list (JSON among them) would otherwise delete them from the target.
 */
export function verbatimEntries(
  skipped: readonly ExtractedEntry[] | undefined
): TranslatedEntry[] {
  if (!skipped) return [];
  return skipped
    .filter((entry) => VERBATIM_SKIP_REASONS.has(skipReasonOf(entry) ?? ''))
    .map((entry) => ({ ...entry, translation: entry.value }));
}

/** Count skipped entries per reason, for status and dry-run reports. */
export function countSkipReasons(
  skipped: readonly ExtractedEntry[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of skipped) {
    const reason = skipReasonOf(entry) ?? 'unknown';
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return counts;
}

const SKIP_REASON_LABELS: Record<string, string> = {
  pipe_pluralization: 'pipe pluralization',
  [SKIP_REASON_EXCLUDED_KEY]: 'exclude_keys',
  [SKIP_REASON_JSON_SCHEMA]: '$schema',
};

/**
 * A short description of why keys were skipped, for the parenthetical after a
 * skipped count: the label alone for one reason, a count per label otherwise.
 */
export function describeSkipReasons(byReason: Record<string, number>): string {
  const reasons = Object.entries(byReason).filter(([, count]) => count > 0);
  const label = (reason: string) =>
    Object.hasOwn(SKIP_REASON_LABELS, reason)
      ? SKIP_REASON_LABELS[reason]!
      : reason;
  if (reasons.length === 1) return label(reasons[0]![0]);
  return reasons
    .map(([reason, count]) => `${count} ${label(reason)}`)
    .join(', ');
}
