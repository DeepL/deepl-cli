import type {
  ExtractedEntry,
  FormatParser,
  TranslatedEntry,
} from './format.js';
import { detectIndent } from './util/detect-indent.js';
import { setOwnMember } from '../utils/own-members.js';
import { ValidationError } from '../utils/errors.js';
import { sanitizeForTerminal } from '../utils/control-chars.js';

/** Metadata key under which an entry carries its source message descriptor. */
const DESCRIPTOR_METADATA_KEY = 'formatjs';

/** Fields `formatjs extract` writes besides defaultMessage and description. */
const SOURCE_LOCATION_FIELDS = ['file', 'line', 'col', 'start', 'end'];

const SHAPE_FIELDS = new Set([
  'defaultMessage',
  'description',
  ...SOURCE_LOCATION_FIELDS,
]);

type Descriptor = Record<string, unknown>;

function stripBom(content: string): string {
  return content.replace(/^\uFEFF/, '');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The translator-facing context a description gives: a string as written, an
 * object (FormatJS allows one) as compact JSON, anything else none.
 */
function descriptionContext(description: unknown): string | undefined {
  if (typeof description === 'string') {
    return description.trim() ? description : undefined;
  }
  if (typeof description === 'object' && description !== null) {
    return JSON.stringify(description);
  }
  return undefined;
}

/**
 * True when `content` is the default output of `formatjs extract`: a non-empty
 * object whose every entry is `{ defaultMessage: string, description?: string |
 * object }`, optionally with the source-location fields `--extract-source-location`
 * adds, and nothing else. Used to recognize extraction output before anyone has
 * configured a `formatjs` bucket, so it is strict: one entry out of shape and
 * the file is plain JSON.
 */
export function isFormatJsExtraction(content: string): boolean {
  let data: unknown;
  try {
    data = JSON.parse(stripBom(content));
  } catch {
    return false;
  }
  if (!isPlainObject(data)) return false;
  const values = Object.values(data);
  if (values.length === 0) return false;
  return values.every((value) => {
    if (!isPlainObject(value)) return false;
    if (typeof value['defaultMessage'] !== 'string') return false;
    if (!Object.keys(value).every((field) => SHAPE_FIELDS.has(field))) {
      return false;
    }
    const description = value['description'];
    return (
      description === undefined ||
      typeof description === 'string' ||
      isPlainObject(description)
    );
  });
}

/**
 * Message files written by `formatjs extract` (react-intl):
 * `{ "<id>": { "defaultMessage": "…", "description": "…" } }`.
 *
 * Only defaultMessage is translatable. The description is a note for
 * translators: it becomes the entry's context, which sync sends with that key's
 * translation request, and every other field of the descriptor is written to
 * the target exactly as the source has it.
 */
export class FormatJsFormatParser implements FormatParser {
  readonly name = 'FormatJS extracted messages';
  readonly configKey = 'formatjs';
  // Extraction output is `.json`, which the json parser owns for extension
  // lookups; this parser is reached only through a `formatjs` bucket.
  readonly extensions: string[] = [];
  readonly sendsEntryContext = true;

  extract(content: string): ExtractedEntry[] {
    const data = this.parse(content);
    if (data === undefined) return [];

    const entries: ExtractedEntry[] = [];
    for (const [id, descriptor] of Object.entries(data)) {
      if (
        !isPlainObject(descriptor) ||
        typeof descriptor['defaultMessage'] !== 'string'
      ) {
        throw new ValidationError(
          `FormatJS: message "${sanitizeForTerminal(id)}" has no string defaultMessage, ` +
            'so this file is not `formatjs extract` output.',
          'Use the json format for plain JSON message files, or point the formatjs bucket at the extracted file.'
        );
      }
      const entry: ExtractedEntry = {
        key: id,
        value: descriptor['defaultMessage'],
        metadata: {
          [DESCRIPTOR_METADATA_KEY]: JSON.parse(
            JSON.stringify(descriptor)
          ) as Descriptor,
        },
      };
      const context = descriptionContext(descriptor['description']);
      if (context !== undefined) entry.context = context;
      entries.push(entry);
    }
    return entries;
  }

  reconstruct(content: string, entries: TranslatedEntry[]): string {
    const clean = stripBom(content);
    const template = (clean.trim() ? this.parse(clean) : undefined) ?? {};
    const indent = detectIndent(clean);
    const trailingNewline = content.endsWith('\n');

    const byId = new Map<string, TranslatedEntry>();
    for (const entry of entries) byId.set(entry.key, entry);

    const out = Object.create(null) as Record<string, Descriptor>;
    const write = (entry: TranslatedEntry, existing: unknown): void => {
      const source = entry.metadata?.[DESCRIPTOR_METADATA_KEY];
      const base = isPlainObject(source)
        ? source
        : isPlainObject(existing)
          ? existing
          : {};
      setOwnMember(out, entry.key, {
        ...base,
        defaultMessage: entry.translation,
      });
    };

    for (const id of Object.keys(template)) {
      const entry = byId.get(id);
      if (entry) write(entry, template[id]);
    }
    for (const entry of entries) {
      if (!Object.hasOwn(out, entry.key)) write(entry, undefined);
    }

    let result = JSON.stringify(out, null, indent);
    if (trailingNewline) result += '\n';
    return result;
  }

  extractContext(content: string, key: string): string | undefined {
    const data = this.parse(content);
    if (data === undefined || !Object.hasOwn(data, key)) return undefined;
    const descriptor = data[key];
    return isPlainObject(descriptor)
      ? descriptionContext(descriptor['description'])
      : undefined;
  }

  private parse(content: string): Record<string, unknown> | undefined {
    const clean = stripBom(content);
    if (!clean.trim()) return undefined;
    const data: unknown = JSON.parse(clean);
    if (!isPlainObject(data)) {
      throw new ValidationError(
        'FormatJS: the file is not a JSON object of message descriptors, so it is not `formatjs extract` output.',
        'Use the json format for other JSON message files.'
      );
    }
    return data;
  }
}
