import {
  extractExistingTranslations,
  extractTranslatable,
  walkBuckets,
} from '../../../src/sync/sync-bucket-walker';
import type { ExtractedEntry, FormatParser } from '../../../src/formats/index';
import { FormatRegistry } from '../../../src/formats/index';
import { JsonFormatParser } from '../../../src/formats/json';
import type { ResolvedSyncConfig } from '../../../src/sync/sync-config';
import { ValidationError } from '../../../src/utils/errors';
import { Logger } from '../../../src/utils/logger';

jest.mock('fast-glob', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('fs', () => {
  const actual = jest.requireActual('fs');
  return {
    ...actual,
    promises: {
      ...actual.promises,
      readFile: jest.fn(),
      stat: jest.fn(),
    },
  };
});

import fg from 'fast-glob';
import * as fs from 'fs';

const mockFg = fg as jest.MockedFunction<typeof fg>;
const mockReadFile = fs.promises.readFile as jest.Mock;
const mockStat = fs.promises.stat as jest.Mock;

function makeConfig(
  overrides: Partial<ResolvedSyncConfig> = {}
): ResolvedSyncConfig {
  return {
    version: 1,
    source_locale: 'en',
    target_locales: ['de'],
    buckets: { json: { include: ['locales/en.json'] } },
    configPath: '/test/.deepl-sync.yaml',
    projectRoot: '/test',
    overrides: {},
    ...overrides,
  };
}

function makeRegistry(): FormatRegistry {
  const registry = new FormatRegistry();
  registry.register(new JsonFormatParser());
  return registry;
}

async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of iter) out.push(x);
  return out;
}

describe('walkBuckets', () => {
  beforeEach(() => {
    mockFg.mockReset();
    mockReadFile.mockReset();
    mockStat.mockReset();
    mockStat.mockResolvedValue({ size: 1024 });
  });

  it('yields one entry per source file with parsed entries', async () => {
    mockFg.mockResolvedValue(['/test/locales/en.json'] as never);
    mockReadFile.mockResolvedValue('{"greeting":"Hello"}');

    const result = await collect(walkBuckets(makeConfig(), makeRegistry()));

    expect(result).toHaveLength(1);
    expect(result[0]!.bucket).toBe('json');
    expect(result[0]!.relPath).toBe('locales/en.json');
    expect(result[0]!.entries).toEqual([{ key: 'greeting', value: 'Hello' }]);
    expect(result[0]!.skippedEntries).toEqual([]);
    expect(result[0]!.isMultiLocale).toBe(false);
  });

  it('partitions entries tagged with metadata.skipped into skippedEntries', async () => {
    mockFg.mockResolvedValue(['/test/locales/en.json'] as never);
    mockReadFile.mockResolvedValue('{}');

    const stubRegistry = new FormatRegistry();
    stubRegistry.register({
      name: 'Stub',
      configKey: 'json',
      extensions: ['.json'],
      extract: () => [
        { key: 'a', value: 'Hello' },
        {
          key: 'b',
          value: '{0}none|{1}one|[2,*]many',
          metadata: { skipped: { reason: 'pipe_pluralization' } },
        },
        { key: 'c', value: 'Goodbye' },
      ],
      reconstruct: (content: string) => content,
    });

    const result = await collect(walkBuckets(makeConfig(), stubRegistry));

    expect(result[0]!.entries.map((e) => e.key)).toEqual(['a', 'c']);
    expect(result[0]!.skippedEntries.map((e) => e.key)).toEqual(['b']);
  });

  describe('exclude_keys', () => {
    const source = JSON.stringify({
      brand: { name: 'Acme' },
      greeting: 'Hello',
    });

    it('moves excluded keys into skippedEntries with reason excluded_key', async () => {
      mockFg.mockResolvedValue(['/test/locales/en.json'] as never);
      mockReadFile.mockResolvedValue(source);
      const config = makeConfig({
        buckets: {
          json: { include: ['locales/en.json'], exclude_keys: ['brand.*'] },
        },
      });

      const [walked] = await collect(walkBuckets(config, makeRegistry()));

      expect(walked!.entries.map((e) => e.key)).toEqual(['greeting']);
      expect(walked!.skippedEntries).toEqual([
        {
          key: 'brand.name',
          value: 'Acme',
          metadata: { skipped: { reason: 'excluded_key' } },
        },
      ]);
    });

    it('applies the exclusions to entries served from the file cache', async () => {
      mockFg.mockResolvedValue(['/test/locales/en.json'] as never);
      const config = makeConfig({
        buckets: {
          json: { include: ['locales/en.json'], exclude_keys: ['brand.*'] },
        },
      });
      const fileCache = new Map([
        [
          '/test/locales/en.json',
          {
            content: source,
            entries: new JsonFormatParser().extract(source),
          },
        ],
      ]);

      const [walked] = await collect(
        walkBuckets(config, makeRegistry(), { fileCache })
      );

      expect(walked!.entries.map((e) => e.key)).toEqual(['greeting']);
      expect(walked!.skippedEntries.map((e) => e.key)).toEqual(['brand.name']);
      expect(mockReadFile).not.toHaveBeenCalled();
    });

    it('yields a parser that also excludes the keys on a target read', async () => {
      mockFg.mockResolvedValue(['/test/locales/en.json'] as never);
      mockReadFile.mockResolvedValue(source);
      const config = makeConfig({
        buckets: {
          json: { include: ['locales/en.json'], exclude_keys: ['brand.*'] },
        },
      });

      const [walked] = await collect(walkBuckets(config, makeRegistry()));
      const target = JSON.stringify({
        brand: { name: 'Acme' },
        greeting: 'Hallo',
      });

      expect([...extractExistingTranslations(walked!.parser, target)]).toEqual([
        ['greeting', 'Hallo'],
      ]);
    });
  });

  describe('FormatJS hint for a json bucket', () => {
    const FORMATJS =
      '{"app.save": {"defaultMessage": "Save", "description": "Toolbar button"}}';
    let warn: jest.SpyInstance;
    let run = 0;

    beforeEach(() => {
      warn = jest.spyOn(Logger, 'warn').mockImplementation(() => undefined);
      run++;
    });

    afterEach(() => {
      warn.mockRestore();
    });

    // A distinct config path per test: the hint is said once per bucket of a
    // given configuration per process.
    const config = (buckets?: ResolvedSyncConfig['buckets']) =>
      makeConfig({
        configPath: `/test-${run}/.deepl-sync.yaml`,
        ...(buckets && { buckets }),
      });

    const hints = () =>
      warn.mock.calls.filter((c) => String(c[0]).includes('formatjs'));

    it('points a json bucket over formatjs extract output at the formatjs format, once', async () => {
      mockFg.mockResolvedValue([
        '/test/lang/en.json',
        '/test/lang/extra.json',
      ] as never);
      mockReadFile.mockResolvedValue(FORMATJS);

      const result = await collect(walkBuckets(config(), makeRegistry()));

      expect(result).toHaveLength(2);
      expect(hints()).toHaveLength(1);
      const message = String(hints()[0]![0]);
      expect(message).toContain('Bucket "json"');
      expect(message).toContain('lang/en.json');
      expect(message).toContain('description');
      expect(message).not.toContain('\n');
    });

    it('escapes control characters in the file name it names', async () => {
      mockFg.mockResolvedValue(['/test/lang/en\nWARN forged.json'] as never);
      mockReadFile.mockResolvedValue(FORMATJS);

      await collect(walkBuckets(config(), makeRegistry()));

      const message = String(hints()[0]![0]);
      expect(message).toContain('lang/en?WARN forged.json');
      expect(message).not.toContain('\n');
    });

    it('says nothing for plain JSON, even with a defaultMessage key', async () => {
      mockFg.mockResolvedValue(['/test/locales/en.json'] as never);
      mockReadFile.mockResolvedValue(
        '{"nav": {"defaultMessage": "Home", "title": "Title"}}'
      );

      await collect(walkBuckets(config(), makeRegistry()));

      expect(hints()).toHaveLength(0);
    });
  });

  it('calls fast-glob with followSymbolicLinks:false (symlink-exfil defense)', async () => {
    mockFg.mockResolvedValue([] as never);
    await collect(walkBuckets(makeConfig(), makeRegistry()));

    expect(mockFg).toHaveBeenCalledWith(
      ['locales/en.json'],
      expect.objectContaining({ followSymbolicLinks: false })
    );
  });

  it('skips buckets with no registered parser when strictParser is unset', async () => {
    mockFg.mockResolvedValue([] as never);
    const config = makeConfig({ buckets: { xliff: { include: ['x.xlf'] } } });
    const emptyRegistry = new FormatRegistry();

    const result = await collect(walkBuckets(config, emptyRegistry));

    expect(result).toHaveLength(0);
  });

  it('throws ValidationError on missing parser when strictParser is set', async () => {
    const config = makeConfig({ buckets: { xliff: { include: ['x.xlf'] } } });
    const emptyRegistry = new FormatRegistry();

    await expect(
      collect(walkBuckets(config, emptyRegistry, { strictParser: true }))
    ).rejects.toBeInstanceOf(ValidationError);
  });

  describe('sync.limits enforcement', () => {
    it('skips files whose size exceeds sync.limits.max_file_bytes', async () => {
      mockFg.mockResolvedValue(['/test/locales/en.json'] as never);
      mockStat.mockResolvedValue({ size: 5_000_000 });

      const config = makeConfig({
        sync: {
          concurrency: 5,
          batch_size: 50,
          limits: { max_file_bytes: 4_000_000 },
        },
      });
      const result = await collect(walkBuckets(config, makeRegistry()));

      expect(result).toHaveLength(0);
      expect(mockReadFile).not.toHaveBeenCalled();
    });

    it('skips files whose entry count exceeds sync.limits.max_entries_per_file', async () => {
      mockFg.mockResolvedValue(['/test/locales/en.json'] as never);
      const bigObj: Record<string, string> = {};
      for (let i = 0; i < 6; i++) bigObj[`k${i}`] = `v${i}`;
      mockReadFile.mockResolvedValue(JSON.stringify(bigObj));

      const config = makeConfig({
        sync: {
          concurrency: 5,
          batch_size: 50,
          limits: { max_entries_per_file: 5 },
        },
      });
      const result = await collect(walkBuckets(config, makeRegistry()));

      expect(result).toHaveLength(0);
    });

    it('passes through files within the configured caps', async () => {
      mockFg.mockResolvedValue(['/test/locales/en.json'] as never);
      mockStat.mockResolvedValue({ size: 100 });
      mockReadFile.mockResolvedValue('{"a":"Hello"}');

      const config = makeConfig({
        sync: {
          concurrency: 5,
          batch_size: 50,
          limits: { max_file_bytes: 1024, max_entries_per_file: 10 },
        },
      });
      const result = await collect(walkBuckets(config, makeRegistry()));

      expect(result).toHaveLength(1);
      expect(result[0]!.entries).toEqual([{ key: 'a', value: 'Hello' }]);
    });

    it('skips entire bucket when glob returns more files than sync.limits.max_source_files', async () => {
      mockFg.mockResolvedValue(
        Array.from({ length: 10 }, (_, i) => `/test/locales/en/${i}.json`)
      );

      const config = makeConfig({
        sync: {
          concurrency: 5,
          batch_size: 50,
          limits: { max_source_files: 3 },
        },
      });
      const result = await collect(walkBuckets(config, makeRegistry()));

      expect(result).toHaveLength(0);
      expect(mockStat).not.toHaveBeenCalled();
      expect(mockReadFile).not.toHaveBeenCalled();
    });

    it('processes the bucket when file count equals max_source_files', async () => {
      mockFg.mockResolvedValue(['/test/locales/en.json'] as never);
      mockStat.mockResolvedValue({ size: 100 });
      mockReadFile.mockResolvedValue('{"a":"Hello"}');

      const config = makeConfig({
        sync: {
          concurrency: 5,
          batch_size: 50,
          limits: { max_source_files: 1 },
        },
      });
      const result = await collect(walkBuckets(config, makeRegistry()));

      expect(result).toHaveLength(1);
    });

    it('skips files where a laravel_php parser depth cap is exceeded', async () => {
      mockFg.mockResolvedValue(['/test/lang/en.php'] as never);
      mockStat.mockResolvedValue({ size: 200 });
      mockReadFile.mockResolvedValue(
        `<?php return ['a' => ['b' => ['c' => ['d' => 'too deep']]]];`
      );

      const { PhpArraysFormatParser } =
        await import('../../../src/formats/php-arrays');
      const registry = new FormatRegistry();
      registry.register(new PhpArraysFormatParser());

      const config = makeConfig({
        buckets: { laravel_php: { include: ['lang/en.php'] } },
        sync: {
          concurrency: 5,
          batch_size: 50,
          limits: { max_depth: 2 },
        },
      });
      const result = await collect(walkBuckets(config, registry));

      expect(result).toHaveLength(0);
    });
  });

  describe('key-collision rejection', () => {
    it('skips a file whose keys collide rather than ending the run', async () => {
      mockFg.mockResolvedValue([
        '/test/locales/en.json',
        '/test/locales/other.json',
      ] as never);
      mockReadFile.mockImplementation((p: string) =>
        Promise.resolve(
          p.endsWith('en.json')
            ? '{"a.b":"FLAT","a":{"b":"NESTED"}}'
            : '{"ok":"Hello"}'
        )
      );

      const warn = jest.spyOn(Logger, 'warn').mockImplementation(() => {});
      const seen: string[] = [];
      for await (const walked of walkBuckets(makeConfig(), makeRegistry())) {
        seen.push(walked.relPath);
      }

      expect(seen).toEqual(['locales/other.json']);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Skipping locales/en.json')
      );
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("'a.b'"));
    });
  });
});

describe('extractTranslatable', () => {
  function makeParser(
    entries: ExtractedEntry[],
    opts: { multiLocale?: boolean } = {}
  ): FormatParser {
    return {
      multiLocale: opts.multiLocale,
      extract: jest.fn((_content: string, _locale?: string) => entries),
      reconstruct: jest.fn(),
      format: 'json',
    } as unknown as FormatParser;
  }

  it('drops entries tagged with metadata.skipped from the returned list', () => {
    const parser = makeParser([
      { key: 'greeting', value: 'Hello' },
      {
        key: 'plural',
        value: '|{n} item',
        metadata: { skipped: 'pipe_pluralization' },
      },
      { key: 'farewell', value: 'Goodbye' },
    ]);
    const result = extractTranslatable(parser, '<content>');
    expect(result.map((e) => e.key)).toEqual(['greeting', 'farewell']);
  });

  it('forwards locale to the parser only when multiLocale is true', () => {
    const parser = makeParser([], { multiLocale: true });
    extractTranslatable(parser, '<content>', 'de');
    expect(parser.extract).toHaveBeenCalledWith('<content>', 'de');
  });

  it('omits locale argument for non-multiLocale parsers', () => {
    const parser = makeParser([], { multiLocale: false });
    extractTranslatable(parser, '<content>', 'de');
    expect(parser.extract).toHaveBeenCalledWith('<content>');
  });

  it('returns an empty array when every entry is skipped', () => {
    const parser = makeParser([
      { key: 'a', value: '|x', metadata: { skipped: 'pipe_pluralization' } },
      { key: 'b', value: '|y', metadata: { skipped: 'pipe_pluralization' } },
    ]);
    expect(extractTranslatable(parser, '<content>')).toEqual([]);
  });
});

describe('extractExistingTranslations', () => {
  function makeParser(
    entries: ExtractedEntry[],
    opts: {
      multiLocale?: boolean;
      translations?: Map<string, string>;
    } = {}
  ): FormatParser {
    return {
      multiLocale: opts.multiLocale,
      extract: jest.fn((_content: string, _locale?: string) => entries),
      reconstruct: jest.fn(),
      ...(opts.translations && {
        extractTranslations: jest.fn(
          (_content: string, _locale?: string) => opts.translations
        ),
      }),
      format: 'json',
    } as unknown as FormatParser;
  }

  it('reads value for a parser that does not override the read', () => {
    const parser = makeParser([
      { key: 'greeting', value: 'Hallo' },
      { key: 'farewell', value: 'Tschuess' },
    ]);

    expect([...extractExistingTranslations(parser, '<content>')]).toEqual([
      ['greeting', 'Hallo'],
      ['farewell', 'Tschuess'],
    ]);
  });

  it('drops skipped entries on the value path, as the diff paths do', () => {
    const parser = makeParser([
      { key: 'greeting', value: 'Hallo' },
      {
        key: 'plural',
        value: '|{n} item',
        metadata: { skipped: 'pipe_pluralization' },
      },
    ]);

    expect([
      ...extractExistingTranslations(parser, '<content>').keys(),
    ]).toEqual(['greeting']);
  });

  it('prefers the parser override, so the source text is never returned', () => {
    const parser = makeParser([{ key: 'Hello', value: 'Hello' }], {
      translations: new Map([['Hello', 'Hola']]),
    });

    expect(extractExistingTranslations(parser, '<content>').get('Hello')).toBe(
      'Hola'
    );
  });

  it('forwards locale to the override only when multiLocale is true', () => {
    const multi = makeParser([], {
      multiLocale: true,
      translations: new Map(),
    });
    extractExistingTranslations(multi, '<content>', 'de');
    expect(multi.extractTranslations).toHaveBeenCalledWith('<content>', 'de');

    const single = makeParser([], {
      multiLocale: false,
      translations: new Map(),
    });
    extractExistingTranslations(single, '<content>', 'de');
    expect(single.extractTranslations).toHaveBeenCalledWith(
      '<content>',
      undefined
    );
  });
});
