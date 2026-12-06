import {
  compileKeyMatcher,
  countSkipReasons,
  describeSkipReasons,
  skipReasonOf,
  tagExcludedEntries,
  verbatimEntries,
  withKeyExclusions,
  SKIP_REASON_EXCLUDED_KEY,
} from '../../../src/sync/sync-key-exclusions';
import { FormatJsFormatParser } from '../../../src/formats/formatjs';
import { JsonFormatParser } from '../../../src/formats/json';
import { PoFormatParser } from '../../../src/formats/po';
import { YamlFormatParser } from '../../../src/formats/yaml';
import type { ExtractedEntry } from '../../../src/formats/format';

describe('compileKeyMatcher', () => {
  it('should match a literal key exactly', () => {
    const match = compileKeyMatcher(['$schema']);
    expect(match('$schema')).toBe(true);
    expect(match('a.$schema')).toBe(false);
    expect(match('$schemas')).toBe(false);
  });

  it('should keep * within one segment', () => {
    const match = compileKeyMatcher(['brand.*']);
    expect(match('brand.name')).toBe(true);
    expect(match('brand.logo.alt')).toBe(false);
    expect(match('brand')).toBe(false);
  });

  it('should match a segment prefix with *', () => {
    const match = compileKeyMatcher(['_*']);
    expect(match('_comment')).toBe(true);
    expect(match('nav._comment')).toBe(false);
  });

  it('should let ** span zero or more segments', () => {
    const match = compileKeyMatcher(['**.url']);
    expect(match('url')).toBe(true);
    expect(match('a.url')).toBe(true);
    expect(match('a.b.url')).toBe(true);
    expect(match('a.urls')).toBe(false);

    const tail = compileKeyMatcher(['legal.**']);
    expect(tail('legal')).toBe(true);
    expect(tail('legal.terms.body')).toBe(true);
    expect(tail('legalese')).toBe(false);

    const middle = compileKeyMatcher(['a.**.b']);
    expect(middle('a.b')).toBe(true);
    expect(middle('a.x.y.b')).toBe(true);
    expect(middle('a.x.c')).toBe(false);
  });

  it('should match ? against one character', () => {
    const match = compileKeyMatcher(['item?']);
    expect(match('item1')).toBe(true);
    expect(match('item12')).toBe(false);
  });

  it('should expand brace groups', () => {
    const match = compileKeyMatcher(['meta.{title,description}']);
    expect(match('meta.title')).toBe(true);
    expect(match('meta.description')).toBe(true);
    expect(match('meta.author')).toBe(false);
  });

  it('should treat regex metacharacters as literals', () => {
    const match = compileKeyMatcher(['a+b.(c)']);
    expect(match('a+b.(c)')).toBe(true);
    expect(match('aab.c')).toBe(false);
  });

  it('should treat the YAML level separator U+0000 like a dot', () => {
    const match = compileKeyMatcher(['brand.*', '**.url']);
    expect(match('brand\u0000name')).toBe(true);
    expect(match('a\u0000b\u0000url')).toBe(true);
    expect(match('brand\u0000logo\u0000alt')).toBe(false);
  });

  it('should exclude nested YAML keys through the parser wrapper', () => {
    const parser = withKeyExclusions(new YamlFormatParser(), ['brand.*']);
    const reasons = parser
      .extract('brand:\n  name: Acme\ngreeting: Hello\n')
      .map((e) => skipReasonOf(e));
    expect(reasons).toEqual([SKIP_REASON_EXCLUDED_KEY, undefined]);
  });

  it('should match nothing for an empty list', () => {
    expect(compileKeyMatcher([])('anything')).toBe(false);
  });
});

describe('tagExcludedEntries', () => {
  it('should tag matching entries with excluded_key and leave others alone', () => {
    const entries: ExtractedEntry[] = [
      { key: 'brand.name', value: 'Acme' },
      { key: 'greeting', value: 'Hello' },
    ];
    const tagged = tagExcludedEntries(entries, compileKeyMatcher(['brand.*']));
    expect(skipReasonOf(tagged[0]!)).toBe(SKIP_REASON_EXCLUDED_KEY);
    expect(tagged[1]).toBe(entries[1]);
  });

  it('should keep an existing skip reason', () => {
    const entries: ExtractedEntry[] = [
      {
        key: 'apples',
        value: 'one|many',
        metadata: { skipped: { reason: 'pipe_pluralization' } },
      },
    ];
    const tagged = tagExcludedEntries(entries, compileKeyMatcher(['apples']));
    expect(skipReasonOf(tagged[0]!)).toBe('pipe_pluralization');
  });

  it('should keep other metadata on a tagged entry', () => {
    const tagged = tagExcludedEntries(
      [{ key: 'k', value: 'v', metadata: { description: 'd' } }],
      compileKeyMatcher(['k'])
    );
    expect(tagged[0]!.metadata).toEqual({
      description: 'd',
      skipped: { reason: SKIP_REASON_EXCLUDED_KEY },
    });
  });
});

describe('withKeyExclusions', () => {
  it('should return the parser itself when there are no patterns', () => {
    const parser = new JsonFormatParser();
    expect(withKeyExclusions(parser, undefined)).toBe(parser);
    expect(withKeyExclusions(parser, [])).toBe(parser);
  });

  it('should tag excluded keys on extract and delegate the rest', () => {
    const parser = withKeyExclusions(new JsonFormatParser(), ['brand.*']);
    const entries = parser.extract(
      JSON.stringify({ brand: { name: 'Acme' }, hi: 'Hello' })
    );
    expect(entries.map((e) => [e.key, skipReasonOf(e)])).toEqual([
      ['brand.name', SKIP_REASON_EXCLUDED_KEY],
      ['hi', undefined],
    ]);
    expect(parser.configKey).toBe('json');
    expect(parser.extractTranslations).toBeUndefined();
  });

  it('should drop excluded keys from a bilingual parser translation map', () => {
    const po = [
      'msgid "brand"',
      'msgstr "Acme GmbH"',
      '',
      'msgid "hello"',
      'msgstr "Hallo"',
      '',
    ].join('\n');
    const parser = withKeyExclusions(new PoFormatParser(), ['brand']);
    const map = parser.extractTranslations!(po);
    expect(map.has('brand')).toBe(false);
    expect(map.get('hello')).toBe('Hallo');
  });

  it('should keep a parser that sends entry contexts sending them', () => {
    const parser = withKeyExclusions(new FormatJsFormatParser(), ['x']);
    expect(parser.sendsEntryContext).toBe(true);
  });

  it('should keep the exclusions on a depth-bounded copy', () => {
    const parser = withKeyExclusions(new JsonFormatParser(), ['x']);
    const bounded = parser.withMaxDepth!(5);
    expect(skipReasonOf(bounded.extract('{"x":"1"}')[0]!)).toBe(
      SKIP_REASON_EXCLUDED_KEY
    );
  });
});

describe('verbatimEntries', () => {
  it('should carry excluded entries with the source value as translation', () => {
    const skipped: ExtractedEntry[] = [
      {
        key: 'brand.name',
        value: 'Acme',
        metadata: { skipped: { reason: SKIP_REASON_EXCLUDED_KEY } },
      },
      {
        key: 'apples',
        value: 'one|many',
        metadata: { skipped: { reason: 'pipe_pluralization' } },
      },
    ];
    expect(verbatimEntries(skipped)).toEqual([
      { ...skipped[0], translation: 'Acme' },
    ]);
  });

  it('should carry a JSON $schema with its source value', () => {
    const skipped: ExtractedEntry[] = [
      {
        key: '$schema',
        value: './schema.json',
        metadata: { skipped: { reason: 'json_schema' } },
      },
    ];
    expect(verbatimEntries(skipped)).toEqual([
      { ...skipped[0], translation: './schema.json' },
    ]);
  });

  it('should return nothing for undefined', () => {
    expect(verbatimEntries(undefined)).toEqual([]);
  });
});

describe('countSkipReasons', () => {
  it('should count entries per reason', () => {
    const counts = countSkipReasons([
      { key: 'a', value: '', metadata: { skipped: { reason: 'x' } } },
      { key: 'b', value: '', metadata: { skipped: { reason: 'x' } } },
      { key: 'c', value: '', metadata: { skipped: { reason: 'y' } } },
    ]);
    expect([...counts]).toEqual([
      ['x', 2],
      ['y', 1],
    ]);
  });
});

describe('describeSkipReasons', () => {
  it('should name a single reason without a count', () => {
    expect(describeSkipReasons({ pipe_pluralization: 2 })).toBe(
      'pipe pluralization'
    );
    expect(describeSkipReasons({ excluded_key: 3 })).toBe('exclude_keys');
    expect(describeSkipReasons({ json_schema: 1 })).toBe('$schema');
  });

  it('should count each reason when there are several', () => {
    expect(
      describeSkipReasons({ excluded_key: 3, pipe_pluralization: 1 })
    ).toBe('3 exclude_keys, 1 pipe pluralization');
  });

  it('should fall back to the raw reason for an unknown one', () => {
    expect(describeSkipReasons({ something_else: 1 })).toBe('something_else');
  });
});
