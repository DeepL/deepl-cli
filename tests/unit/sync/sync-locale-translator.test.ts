import { LocaleTranslator } from '../../../src/sync/sync-locale-translator';
import type { LocaleTranslatorContext } from '../../../src/sync/sync-locale-translator';
import type { ResolvedSyncConfig } from '../../../src/sync/sync-config';
import type { SyncDiff } from '../../../src/sync/types';
import type { KeyContext } from '../../../src/sync/sync-context';
import type {
  FormatParser,
  TranslatedEntry,
} from '../../../src/formats/format';
import type { TranslationOptions } from '../../../src/types/api';
import { createMockTranslationService } from '../../helpers/mock-factories';

jest.mock('fs', () => ({
  promises: {
    readFile: jest.fn(),
    mkdir: jest.fn(),
    copyFile: jest.fn(),
  },
  // Real values: the backup copy passes COPYFILE_EXCL, so a mock without
  // `constants` makes the call throw before it is ever made.
  constants: jest.requireActual<typeof import('fs')>('fs').constants,
}));

jest.mock('../../../src/utils/atomic-write', () => ({
  atomicWriteFile: jest.fn(),
}));

jest.mock('../../../src/utils/logger', () => ({
  Logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    success: jest.fn(),
    debug: jest.fn(),
    verbose: jest.fn(),
  },
}));

jest.mock('../../../src/sync/sync-utils', () => ({
  ...jest.requireActual('../../../src/sync/sync-utils'),
  resolveTargetPath: jest.fn(),
  assertPathWithinRoot: jest.fn(),
}));

jest.mock('../../../src/sync/translation-validator', () => ({
  validateBatch: jest.fn(),
}));

import * as fs from 'fs';
import { atomicWriteFile } from '../../../src/utils/atomic-write';
import {
  resolveTargetPath,
  assertPathWithinRoot,
} from '../../../src/sync/sync-utils';
import { validateBatch } from '../../../src/sync/translation-validator';
import { Logger } from '../../../src/utils/logger';

const mockReadFile = fs.promises.readFile as jest.MockedFunction<
  typeof fs.promises.readFile
>;
const mockMkdir = fs.promises.mkdir as jest.MockedFunction<
  typeof fs.promises.mkdir
>;
const mockAtomicWriteFile = atomicWriteFile as jest.MockedFunction<
  typeof atomicWriteFile
>;
const mockResolveTargetPath = resolveTargetPath as jest.MockedFunction<
  typeof resolveTargetPath
>;
const mockAssertPathWithinRoot = assertPathWithinRoot as jest.MockedFunction<
  typeof assertPathWithinRoot
>;
const mockValidateBatch = validateBatch as jest.MockedFunction<
  typeof validateBatch
>;

beforeEach(() => {
  mockReadFile.mockRejectedValue(
    Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  );
  mockMkdir.mockResolvedValue(undefined);
  mockAtomicWriteFile.mockResolvedValue(undefined);
  mockResolveTargetPath.mockReturnValue('locales/de.json');
  mockAssertPathWithinRoot.mockReturnValue(undefined);
  mockValidateBatch.mockReturnValue([]);
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTranslationResult(text: string, billedCharacters = text.length) {
  return { text, billedCharacters, detectedSourceLanguage: 'en' as const };
}

function makeDiff(
  key: string,
  value: string,
  metadata?: Record<string, unknown>
): SyncDiff {
  return { key, value, status: 'new' as const, metadata };
}

function makeConfig(
  overrides: Partial<ResolvedSyncConfig> = {}
): ResolvedSyncConfig {
  return {
    version: 1,
    source_locale: 'en',
    target_locales: ['de'],
    buckets: {},
    projectRoot: '/project',
    configPath: '/project/.deepl-sync.yaml',
    overrides: {},
    translation: {},
    validation: { validate_after_sync: false },
    ...overrides,
  };
}

/**
 * A parser that honours `reconstruct`: every entry it is handed is readable
 * back out, which is what the translator verifies before recording a key as
 * translated. `overrides` models one that does not.
 */
function makeParser(overrides: Partial<FormatParser> = {}): FormatParser {
  return {
    name: 'JSON',
    configKey: 'json',
    extensions: ['.json'],
    extract: jest.fn((content: string) =>
      Object.entries(JSON.parse(content) as Record<string, string>).map(
        ([key, value]) => ({ key, value })
      )
    ),
    reconstruct: jest.fn((_content: string, entries: TranslatedEntry[]) =>
      JSON.stringify(
        Object.fromEntries(entries.map((e) => [e.key, e.translation]))
      )
    ),
    ...overrides,
  };
}

function makeCtx(
  diffs: SyncDiff[],
  keyContexts: Map<string, KeyContext>,
  locale = 'de'
): LocaleTranslatorContext {
  return {
    locale,
    relPath: 'locales/en.json',
    content: '{}',
    parser: makeParser(),
    diffs,
    // The same filter processBucket applies.
    toTranslate: diffs.filter(
      (d) => d.status === 'new' || d.status === 'stale'
    ),
    fileLockEntries: {},
    existingTargetEntries: new Map(),
    keyContexts,
    localeGlossaryIds: new Map(),
    localeTmIds: new Map(),
    bucketConfig: { include: ['locales/en.json'] },
    isMultiLocale: false,
  };
}

// ---------------------------------------------------------------------------
// Helpers for capturing translateBatch calls
// ---------------------------------------------------------------------------
type CapturedCall = { texts: string[]; opts: TranslationOptions };

function captureTranslateBatch(returnTexts: string[]): {
  mock: ReturnType<typeof createMockTranslationService>;
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  let callIndex = 0;
  const mock = createMockTranslationService({
    translateBatch: jest
      .fn()
      .mockImplementation((texts: string[], opts: TranslationOptions) => {
        calls.push({ texts: [...texts], opts: { ...opts } });
        const start = callIndex;
        callIndex += texts.length;
        return Promise.resolve(
          texts.map((_, i) =>
            makeTranslationResult(
              returnTexts[start + i] ?? `translated-${start + i}`
            )
          )
        );
      }),
  });
  return { mock, calls };
}

function makeTranslator(
  svc: ReturnType<typeof createMockTranslationService>,
  config: ResolvedSyncConfig,
  forceBatch?: boolean
): LocaleTranslator {
  return new LocaleTranslator(
    svc,
    new Set<string>(),
    config,
    undefined,
    undefined,
    forceBatch,
    undefined,
    undefined
  );
}

// ---------------------------------------------------------------------------
// 1. Path A: plain batch — no context, no custom_instructions
// ---------------------------------------------------------------------------
describe('LocaleTranslator', () => {
  describe('Path A — plain batch', () => {
    it('should call translateBatch without context or custom_instructions', async () => {
      const config = makeConfig();
      const diffs = [
        makeDiff('greeting', 'Hello'),
        makeDiff('farewell', 'Goodbye'),
      ];
      const { mock, calls } = captureTranslateBatch(['Hallo', 'Tschüss']);

      await makeTranslator(mock, config).translate(makeCtx(diffs, new Map()));

      expect(calls).toHaveLength(1);
      expect(calls[0]!.opts.context).toBeUndefined();
      expect(calls[0]!.opts.customInstructions).toBeUndefined();
    });

    it('should include all plain-batch keys in a single translateBatch call', async () => {
      const config = makeConfig();
      const diffs = [
        makeDiff('key.a', 'Alpha'),
        makeDiff('key.b', 'Beta'),
        makeDiff('key.c', 'Gamma'),
      ];
      const { mock, calls } = captureTranslateBatch(['A', 'B', 'C']);

      await makeTranslator(mock, config).translate(makeCtx(diffs, new Map()));

      expect(calls).toHaveLength(1);
      expect(calls[0]!.texts).toHaveLength(3);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Path B1: section-batched context
  // ---------------------------------------------------------------------------
  describe('Path B1 — section-batched context', () => {
    it('should send context field but no custom_instructions for keys with section context', async () => {
      const config = makeConfig();
      // Keys sharing a section parent ("nav") trigger section batching.
      const diffs = [
        makeDiff('nav.home', 'Home'),
        makeDiff('nav.about', 'About'),
        makeDiff('other.key', 'Other'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'nav.home',
          {
            key: 'nav.home',
            context: 'Navigation link',
            occurrences: 1,
            elementType: null,
          },
        ],
        [
          'nav.about',
          {
            key: 'nav.about',
            context: 'Navigation link',
            occurrences: 1,
            elementType: null,
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch([
        'Startseite',
        'Über uns',
        'Andere',
      ]);

      await makeTranslator(mock, config).translate(makeCtx(diffs, keyContexts));

      // Path A call (other.key)
      const plainCall = calls.find((c) => c.opts.context === undefined);
      expect(plainCall).toBeDefined();
      expect(plainCall!.opts.customInstructions).toBeUndefined();

      // Path B1 call (nav.*)
      const contextCall = calls.find(
        (c) => c.opts.context !== undefined && c.opts.context !== ''
      );
      expect(contextCall).toBeDefined();
      expect(contextCall!.opts.context).toMatch(/nav/i);
      expect(contextCall!.opts.customInstructions).toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Path B2: per-key context (--no-batch / forceBatch=false)
  // ---------------------------------------------------------------------------
  describe('Path B2 — per-key context (forceBatch=false)', () => {
    it('should call translateBatch per key with context but no custom_instructions', async () => {
      const config = makeConfig();
      const diffs = [
        makeDiff('btn.save', 'Save'),
        makeDiff('btn.cancel', 'Cancel'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'btn.save',
          {
            key: 'btn.save',
            context: 'Save button label',
            occurrences: 1,
            elementType: null,
          },
        ],
        [
          'btn.cancel',
          {
            key: 'btn.cancel',
            context: 'Cancel button label',
            occurrences: 1,
            elementType: null,
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch(['Speichern', 'Abbrechen']);
      // forceBatch=false → per-key (--no-batch mode)
      await makeTranslator(mock, config, false).translate(
        makeCtx(diffs, keyContexts)
      );

      // Each context key gets its own call
      const contextCalls = calls.filter(
        (c) => c.opts.context && c.opts.context !== ''
      );
      expect(contextCalls).toHaveLength(2);
      for (const call of contextCalls) {
        expect(call.opts.context).toBeTruthy();
        expect(call.opts.customInstructions).toBeUndefined();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 4. Path C: element instruction — custom_instructions specific to element type
  // ---------------------------------------------------------------------------
  describe('Path C — element instruction batch', () => {
    it('should send custom_instructions containing element-specific text for button keys', async () => {
      const config = makeConfig();
      const diffs = [
        makeDiff('cta.submit', 'Submit'),
        makeDiff('nav.home', 'Home'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'cta.submit',
          {
            key: 'cta.submit',
            context: '',
            occurrences: 1,
            elementType: 'button',
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch(['Absenden', 'Startseite']);

      await makeTranslator(mock, config).translate(makeCtx(diffs, keyContexts));

      const instructionCall = calls.find(
        (c) =>
          Array.isArray(c.opts.customInstructions) &&
          c.opts.customInstructions.length > 0
      );
      expect(instructionCall).toBeDefined();
      expect(instructionCall!.opts.customInstructions).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/concise|maximum 3 words/i),
        ])
      );
      expect(instructionCall!.opts.context).toBeUndefined();
    });

    it('should send element-type-specific instructions for anchor (a) elements', async () => {
      const config = makeConfig();
      // Need 2+ keys to trigger the three-way partition (single key uses fast path)
      const diffs = [
        makeDiff('link.read_more', 'Read more'),
        makeDiff('plain.key', 'Plain'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'link.read_more',
          {
            key: 'link.read_more',
            context: '',
            occurrences: 1,
            elementType: 'a',
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch(['Mehr lesen', 'Schlicht']);

      await makeTranslator(mock, config).translate(makeCtx(diffs, keyContexts));

      const instructionCall = calls.find(
        (c) =>
          Array.isArray(c.opts.customInstructions) &&
          c.opts.customInstructions.length > 0
      );
      expect(instructionCall).toBeDefined();
      expect(instructionCall!.opts.customInstructions).toEqual(
        expect.arrayContaining([expect.stringMatching(/link text|concise/i)])
      );
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Path C batch grouping — same element type shares one call; different types are separate
  // ---------------------------------------------------------------------------
  describe('Path C — batch grouping by element type', () => {
    it('should group keys with the same element type into a single translateBatch call', async () => {
      const config = makeConfig();
      const diffs = [
        makeDiff('cta.save', 'Save'),
        makeDiff('cta.delete', 'Delete'),
        makeDiff('cta.submit', 'Submit'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'cta.save',
          {
            key: 'cta.save',
            context: '',
            occurrences: 1,
            elementType: 'button',
          },
        ],
        [
          'cta.delete',
          {
            key: 'cta.delete',
            context: '',
            occurrences: 1,
            elementType: 'button',
          },
        ],
        [
          'cta.submit',
          {
            key: 'cta.submit',
            context: '',
            occurrences: 1,
            elementType: 'button',
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch([
        'Speichern',
        'Löschen',
        'Absenden',
      ]);

      await makeTranslator(mock, config).translate(makeCtx(diffs, keyContexts));

      const instructionCalls = calls.filter(
        (c) =>
          Array.isArray(c.opts.customInstructions) &&
          c.opts.customInstructions.length > 0
      );
      expect(instructionCalls).toHaveLength(1);
      expect(instructionCalls[0]!.texts).toHaveLength(3);
    });

    it('should make separate translateBatch calls for different element types', async () => {
      const config = makeConfig();
      const diffs = [
        makeDiff('cta.save', 'Save'),
        makeDiff('heading.title', 'Welcome'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'cta.save',
          {
            key: 'cta.save',
            context: '',
            occurrences: 1,
            elementType: 'button',
          },
        ],
        [
          'heading.title',
          {
            key: 'heading.title',
            context: '',
            occurrences: 1,
            elementType: 'h1',
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch([
        'Speichern',
        'Willkommen',
      ]);

      await makeTranslator(mock, config).translate(makeCtx(diffs, keyContexts));

      const instructionCalls = calls.filter(
        (c) =>
          Array.isArray(c.opts.customInstructions) &&
          c.opts.customInstructions.length > 0
      );
      expect(instructionCalls).toHaveLength(2);
      const instructions = instructionCalls.map((c) =>
        c.opts.customInstructions!.join(' ')
      );
      expect(instructions.some((i) => /3 words/i.test(i))).toBe(true); // button
      expect(instructions.some((i) => /heading|impactful/i.test(i))).toBe(true); // h1
    });
  });

  // ---------------------------------------------------------------------------
  // 6. Plural slots routed correctly through Path A (new Set(batchIndices) flow)
  // ---------------------------------------------------------------------------
  describe('plural slots — Set(batchIndices) routing', () => {
    it('should include plural slot texts in the plain batch when primary key is a plain key', async () => {
      const config = makeConfig();
      const diffs = [
        makeDiff('item_count', '1 item', {
          msgid_plural: '%d items',
        }),
      ];
      const { mock, calls } = captureTranslateBatch([
        '1 Element',
        '%d Elemente',
      ]);

      await makeTranslator(mock, config).translate(makeCtx(diffs, new Map()));

      // The plain batch call should contain both the singular and plural text.
      // %d is preserved as a placeholder token by preserveVariables, so we
      // only assert on length and a substring that survives preservation.
      const batchCall = calls.find((c) => c.opts.context === undefined);
      expect(batchCall).toBeDefined();
      expect(batchCall!.texts).toHaveLength(2);
      expect(batchCall!.texts[0]).toContain('item');
      expect(batchCall!.texts[1]).toContain('items');
    });

    it('should route plural slot texts through Path C when primary key has an element type', async () => {
      const config = makeConfig();
      // Two diffs to trigger the three-way partition; only btn.count has a plural slot
      const diffs = [
        makeDiff('btn.count', '1 click', { msgid_plural: '%d clicks' }),
        makeDiff('plain.other', 'Other text'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'btn.count',
          {
            key: 'btn.count',
            context: '',
            occurrences: 1,
            elementType: 'button',
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch([
        '1 Klick',
        '%d Klicks',
        'Anderer Text',
      ]);

      await makeTranslator(mock, config).translate(makeCtx(diffs, keyContexts));

      const instructionCall = calls.find(
        (c) =>
          Array.isArray(c.opts.customInstructions) &&
          c.opts.customInstructions.length > 0
      );
      expect(instructionCall).toBeDefined();
      // Both plural forms (singular + plural slot) should be in the instruction batch
      expect(instructionCall!.texts).toHaveLength(2);
    });
  });

  // ---------------------------------------------------------------------------
  // 7. Mutation canary: Path C regresses if generateElementInstruction returns undefined
  // ---------------------------------------------------------------------------
  describe('mutation canary — generateElementInstruction', () => {
    it('should FAIL if generateElementInstruction always returns undefined (Path C regression)', async () => {
      // Explicit canary: asserts that a key with elementType='button'
      // receives custom_instructions in its translation call. The three-way partition only
      // activates with 2+ keys, so we include a plain key alongside the button key.
      //
      // If generateElementInstruction were mutated to return undefined, Path C keys fall
      // through to the plain batch, custom_instructions is absent, and this assertion fails.
      const config = makeConfig();
      const diffs = [
        makeDiff('cta.ok', 'OK'),
        makeDiff('plain.text', 'Some text'), // ensures three-way partition activates
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'cta.ok',
          { key: 'cta.ok', context: '', occurrences: 1, elementType: 'button' },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch(['OK', 'Irgendein Text']);

      await makeTranslator(mock, config).translate(makeCtx(diffs, keyContexts));

      // The button key must have been translated with custom_instructions (Path C).
      // If generateElementInstruction returns undefined the key falls to Path A and
      // both keys are batched together WITHOUT custom_instructions — canary fires.
      const instructionCall = calls.find(
        (c) =>
          Array.isArray(c.opts.customInstructions) &&
          c.opts.customInstructions.length > 0
      );
      expect(instructionCall).toBeDefined();
      expect(instructionCall!.opts.customInstructions).toEqual(
        expect.arrayContaining([expect.stringMatching(/concise|3 words/i)])
      );
    });
  });

  // ---------------------------------------------------------------------------
  // 8. Translation memory / glossary wiring
  // ---------------------------------------------------------------------------
  describe('translation memory and glossary wiring', () => {
    it('should propagate translationMemoryId to every translateBatch call', async () => {
      const TM_ID = 'tm-abc-123';
      const config = makeConfig();
      const diffs = [
        makeDiff('greeting', 'Hello'),
        makeDiff('farewell', 'Goodbye'),
      ];
      const { mock, calls } = captureTranslateBatch(['Hallo', 'Tschüss']);
      const translator = new LocaleTranslator(
        mock,
        new Set<string>(),
        config,
        undefined,
        TM_ID,
        undefined,
        undefined,
        undefined
      );

      await translator.translate(makeCtx(diffs, new Map()));

      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        expect(call.opts.translationMemoryId).toBe(TM_ID);
      }
    });

    it('should propagate glossaryId to every translateBatch call', async () => {
      const GLOSSARY_ID = 'gl-xyz-456';
      const config = makeConfig();
      const diffs = [makeDiff('term.api', 'API')];
      const { mock, calls } = captureTranslateBatch(['API']);
      const translator = new LocaleTranslator(
        mock,
        new Set<string>(),
        config,
        GLOSSARY_ID,
        undefined,
        undefined,
        undefined,
        undefined
      );

      await translator.translate(makeCtx(diffs, new Map()));

      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        expect(call.opts.glossaryId).toBe(GLOSSARY_ID);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 9. Single-key fast path with context
  // ---------------------------------------------------------------------------
  describe('single-key fast path with context', () => {
    it('should attach context to the sole key and record it in contextSentKeys', async () => {
      const config = makeConfig();
      const diffs = [makeDiff('greeting', 'Hello')];
      const keyContexts = new Map<string, KeyContext>([
        [
          'greeting',
          {
            key: 'greeting',
            context: 'Homepage hero line',
            occurrences: 1,
            elementType: null,
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch(['Hallo']);

      const result = await makeTranslator(mock, config).translate(
        makeCtx(diffs, keyContexts)
      );

      expect(calls).toHaveLength(1);
      expect(calls[0]!.opts.context).toBe('Homepage hero line');
      expect(result.contextSentKeys.has('greeting')).toBe(true);
    });

    it('should send no context when forceBatch=true, even with a single key', async () => {
      const config = makeConfig();
      const diffs = [makeDiff('greeting', 'Hello')];
      const keyContexts = new Map<string, KeyContext>([
        [
          'greeting',
          {
            key: 'greeting',
            context: 'Irrelevant in force-batch mode',
            occurrences: 1,
            elementType: null,
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch(['Hallo']);

      const result = await makeTranslator(mock, config, true).translate(
        makeCtx(diffs, keyContexts)
      );

      expect(calls).toHaveLength(1);
      expect(calls[0]!.opts.context).toBeUndefined();
      expect(result.contextSentKeys.has('greeting')).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // 10. Validation counters
  // ---------------------------------------------------------------------------
  describe('validation counters', () => {
    it('should tally warnings and errors from validateBatch when validation is enabled', async () => {
      mockValidateBatch.mockReturnValueOnce([
        {
          key: 'a',
          source: 'Alpha',
          translation: 'A',
          severity: 'warn',
          issues: [
            { check: 'placeholder', severity: 'warn', message: 'warning' },
          ],
        },
        {
          key: 'b',
          source: 'Beta',
          translation: 'B',
          severity: 'error',
          issues: [
            { check: 'placeholder', severity: 'error', message: 'error1' },
            { check: 'placeholder', severity: 'error', message: 'error2' },
          ],
        },
      ]);

      const config = makeConfig({
        validation: { validate_after_sync: true, check_placeholders: true },
      });
      const diffs = [makeDiff('a', 'Alpha'), makeDiff('b', 'Beta')];
      const { mock } = captureTranslateBatch(['A', 'B']);

      const result = await makeTranslator(mock, config).translate(
        makeCtx(diffs, new Map())
      );

      expect(result.validationWarnings).toBe(1);
      expect(result.validationErrors).toBe(2);
    });

    it('should skip validation when validate_after_sync is false', async () => {
      const config = makeConfig({
        validation: { validate_after_sync: false },
      });
      const diffs = [makeDiff('a', 'Alpha')];
      const { mock } = captureTranslateBatch(['A']);

      const result = await makeTranslator(mock, config).translate(
        makeCtx(diffs, new Map())
      );

      expect(mockValidateBatch).not.toHaveBeenCalled();
      expect(result.validationWarnings).toBe(0);
      expect(result.validationErrors).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // 11. Failure bookkeeping — null translation results
  // ---------------------------------------------------------------------------
  describe('failure bookkeeping', () => {
    it('should count null translation results as failed, not translated', async () => {
      const config = makeConfig();
      const diffs = [makeDiff('a', 'Alpha'), makeDiff('b', 'Beta')];
      // translateBatch returns null for the second entry
      const mock = createMockTranslationService({
        translateBatch: jest
          .fn()
          .mockResolvedValue([makeTranslationResult('A'), null]),
      });

      const result = await makeTranslator(mock, config).translate(
        makeCtx(diffs, new Map())
      );

      expect(result.fileResult.translated).toBe(1);
      expect(result.fileResult.failed).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // 12. Current-key handling — existing target translations are preserved
  // ---------------------------------------------------------------------------
  describe('current-key handling', () => {
    it('should preserve existing target translations for "current" diffs', async () => {
      const config = makeConfig();
      const diffs: SyncDiff[] = [
        { key: 'new_key', value: 'New value', status: 'new' },
        { key: 'existing_key', value: 'Old value', status: 'current' },
      ];
      const { mock } = captureTranslateBatch(['Neuer Wert']);

      const ctx: LocaleTranslatorContext = {
        ...makeCtx(diffs, new Map()),
        existingTargetEntries: new Map([
          ['de', new Map([['existing_key', 'Alter Wert (prior translation)']])],
        ]),
      };

      const result = await makeTranslator(mock, config).translate(ctx);

      expect(result.targetEntries.get('existing_key')).toBe(
        'Alter Wert (prior translation)'
      );
      expect(result.targetEntries.get('new_key')).toBe('Neuer Wert');
    });

    // A lockfile entry with no corresponding target content means the file was
    // deleted or emptied, so the key must be translated again rather than
    // falling back to the SOURCE text.
    it('should re-translate a current key whose lockfile entry has no target content', async () => {
      const config = makeConfig();
      const diffs: SyncDiff[] = [
        { key: 'a', value: 'Alpha', status: 'new' },
        { key: 'b', value: 'Beta', status: 'current' },
      ];
      const { mock } = captureTranslateBatch(['A', 'B-übersetzt']);

      const ctx: LocaleTranslatorContext = {
        ...makeCtx(diffs, new Map()),
        existingTargetEntries: new Map(), // no existing translation
        fileLockEntries: {
          b: {
            source_hash: 'h',
            source_text: 'Beta',
            translations: {
              de: {
                hash: 'th',
                translated_at: '2026-04-23T00:00:00Z',
                status: 'translated',
              },
            },
          },
        },
      };

      const result = await makeTranslator(mock, config).translate(ctx);

      expect(result.targetEntries.get('b')).not.toBe('Beta');
      expect(result.targetEntries.get('b')).toBe('B-übersetzt');
    });
  });

  // ---------------------------------------------------------------------------
  // 13. New-locale bootstrap — current keys with no prior translation get re-translated
  // ---------------------------------------------------------------------------
  describe('new-locale bootstrap', () => {
    it('should translate current keys that lack a translation for this locale', async () => {
      const config = makeConfig();
      const diffs: SyncDiff[] = [
        { key: 'existing_key', value: 'Existing value', status: 'current' },
      ];
      const { mock, calls } = captureTranslateBatch(['Existierender Wert']);

      const ctx: LocaleTranslatorContext = {
        ...makeCtx(diffs, new Map()),
        existingTargetEntries: new Map(), // no existing target translations
        fileLockEntries: {}, // no prior lock entry for this locale
      };
      ctx.toTranslate = []; // nothing in the "new/changed" set

      const result = await makeTranslator(mock, config).translate(ctx);

      // New-locale branch translates the untranslatedCurrentKeys set.
      const newLocaleCall = calls.find((c) =>
        c.texts.includes('Existing value')
      );
      expect(newLocaleCall).toBeDefined();
      expect(result.targetEntries.get('existing_key')).toBe(
        'Existierender Wert'
      );
      expect(result.successfulKeys).toContain('existing_key');
      expect(result.fileResult.translated).toBe(1);
    });

    it('should restore preservation placeholders in the new-locale translation result', async () => {
      const config = makeConfig();
      const diffs: SyncDiff[] = [
        { key: 'welcome', value: 'Hello, {name}!', status: 'current' },
      ];
      // Mock the translateBatch so the second call (for new-locale keys) returns
      // a string that contains the protected placeholder token — the restoration
      // path at line ~475 converts it back to {name}.
      let callIdx = 0;
      const mock = createMockTranslationService({
        translateBatch: jest.fn().mockImplementation((texts: string[]) => {
          callIdx++;
          if (callIdx === 1) return Promise.resolve([]);
          return Promise.resolve(
            texts.map((t) =>
              makeTranslationResult(t.replace(/Hello/i, 'Hallo'))
            )
          );
        }),
      });

      const ctx: LocaleTranslatorContext = {
        ...makeCtx(diffs, new Map()),
        existingTargetEntries: new Map(),
        fileLockEntries: {},
      };
      ctx.toTranslate = [];

      const result = await makeTranslator(mock, config).translate(ctx);

      // Placeholder {name} must round-trip through the preservation map.
      expect(result.targetEntries.get('welcome')).toMatch(/\{name\}/);
      expect(result.targetEntries.get('welcome')).toMatch(/Hallo/);
    });

    it('should omit the key when the new-locale translateBatch returns null', async () => {
      // Writing the source value would record untranslated text as a
      // translation: the next run reads it back as an existing translation and
      // skips the key, so the source language is frozen into the locale file
      // permanently. Leaving the key out keeps it retryable.
      const config = makeConfig();
      const diffs: SyncDiff[] = [
        { key: 'existing_key', value: 'Existing value', status: 'current' },
      ];
      const mock = createMockTranslationService({
        translateBatch: jest.fn().mockResolvedValue([null]),
      });

      const ctx: LocaleTranslatorContext = {
        ...makeCtx(diffs, new Map()),
        existingTargetEntries: new Map(),
        fileLockEntries: {},
      };
      ctx.toTranslate = [];

      const result = await makeTranslator(mock, config).translate(ctx);

      expect(result.targetEntries.has('existing_key')).toBe(false);
      expect(result.successfulKeys).not.toContain('existing_key');
      expect(result.fileResult.failed).toBe(1);
    });

    it('should keep a failed backfill key retryable on the next run', async () => {
      // The next run must see the key as untranslated. That is decided by the
      // target file, so a key the failed run left out is picked up again even
      // though nothing recorded the failure.
      const config = makeConfig();
      const diffs: SyncDiff[] = [
        { key: 'existing_key', value: 'Existing value', status: 'current' },
      ];
      const failing = createMockTranslationService({
        translateBatch: jest.fn().mockResolvedValue([null]),
      });

      const firstCtx: LocaleTranslatorContext = {
        ...makeCtx(diffs, new Map()),
        existingTargetEntries: new Map(),
        fileLockEntries: {},
      };
      firstCtx.toTranslate = [];
      const first = await makeTranslator(failing, config).translate(firstCtx);

      const { mock, calls } = captureTranslateBatch(['Existierender Wert']);
      const secondCtx: LocaleTranslatorContext = {
        ...makeCtx(diffs, new Map()),
        // What the failed run left behind is what the second run reads back.
        existingTargetEntries: new Map([['de', first.targetEntries]]),
        fileLockEntries: {},
      };
      secondCtx.toTranslate = [];
      const second = await makeTranslator(mock, config).translate(secondCtx);

      expect(calls.some((c) => c.texts.includes('Existing value'))).toBe(true);
      expect(second.targetEntries.get('existing_key')).toBe(
        'Existierender Wert'
      );
      expect(second.fileResult.failed).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // 14. Target-file handling — read existing target + backup
  // ---------------------------------------------------------------------------
  describe('target-file handling', () => {
    it('should use the existing target file content as the reconstruction template when available', async () => {
      const existingTarget = '{"prior_key":"Vorheriger Wert"}';
      mockReadFile.mockResolvedValueOnce(existingTarget);

      const config = makeConfig();
      const diffs = [makeDiff('greeting', 'Hello')];
      const { mock } = captureTranslateBatch(['Hallo']);
      const parser = makeParser();

      const ctx: LocaleTranslatorContext = {
        ...makeCtx(diffs, new Map()),
        parser,
      };
      ctx.content = '{}'; // source content

      await makeTranslator(mock, config).translate(ctx);

      // reconstruct should have been called with the existing target content as the template
      expect(parser.reconstruct).toHaveBeenCalledWith(
        existingTarget,
        expect.any(Array)
      );
    });

    it('should create a .deepl.bak copy of the existing target when the target exists and backup is not disabled', async () => {
      mockReadFile.mockResolvedValueOnce('{"prior":"X"}');
      const copyFileSpy = fs.promises.copyFile as jest.MockedFunction<
        typeof fs.promises.copyFile
      >;
      copyFileSpy.mockResolvedValueOnce(undefined);

      const config = makeConfig();
      const diffs = [makeDiff('greeting', 'Hello')];
      const { mock } = captureTranslateBatch(['Hallo']);

      await makeTranslator(mock, config).translate(makeCtx(diffs, new Map()));

      expect(copyFileSpy).toHaveBeenCalled();
      const copyArgs = copyFileSpy.mock.calls[0]!;
      expect(String(copyArgs[1])).toMatch(/\.deepl\.bak$/);
    });

    it('should skip the backup when sync.backup is explicitly false', async () => {
      mockReadFile.mockResolvedValueOnce('{"prior":"X"}');
      const copyFileSpy = fs.promises.copyFile as jest.MockedFunction<
        typeof fs.promises.copyFile
      >;
      copyFileSpy.mockResolvedValueOnce(undefined);

      const config = makeConfig({
        sync: { backup: false },
      } as Partial<ResolvedSyncConfig>);
      const diffs = [makeDiff('greeting', 'Hello')];
      const { mock } = captureTranslateBatch(['Hallo']);

      await makeTranslator(mock, config).translate(makeCtx(diffs, new Map()));

      expect(copyFileSpy).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // 6b. Plural slots in three-way partition Path A (multiple diffs, primary in batch)
  // ---------------------------------------------------------------------------
  describe('plural slots — Path A inside three-way partition', () => {
    it('should include plural slot texts in the plain batch when multiple diffs partition to Path A', async () => {
      const config = makeConfig();
      const diffs = [
        makeDiff('item_count', '1 item', { msgid_plural: '%d items' }),
        makeDiff('greeting', 'Hello'),
      ];
      const { mock, calls } = captureTranslateBatch([
        '1 Element',
        '%d Elemente',
        'Hallo',
      ]);

      await makeTranslator(mock, config).translate(makeCtx(diffs, new Map()));

      // The three-way-partition batch should contain the singular text, the plural
      // text (slot), and the second plain key. Single plain batch call.
      const batchCall = calls.find((c) => c.opts.context === undefined);
      expect(batchCall).toBeDefined();
      expect(batchCall!.texts.length).toBeGreaterThanOrEqual(3);
    });

    it('should include plural slot texts in the section-context batch (Path B1)', async () => {
      const config = makeConfig();
      // Two keys under the same section with plurals on one; both share section context
      const diffs = [
        makeDiff('nav.count', '1 link', { msgid_plural: '%d links' }),
        makeDiff('nav.home', 'Home'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'nav.count',
          {
            key: 'nav.count',
            context: 'Navigation count',
            occurrences: 1,
            elementType: null,
          },
        ],
        [
          'nav.home',
          {
            key: 'nav.home',
            context: 'Navigation link',
            occurrences: 1,
            elementType: null,
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch([
        '1 Link',
        '%d Links',
        'Startseite',
      ]);

      await makeTranslator(mock, config).translate(makeCtx(diffs, keyContexts));

      const sectionCall = calls.find(
        (c) => c.opts.context !== undefined && c.opts.context !== ''
      );
      expect(sectionCall).toBeDefined();
      expect(sectionCall!.texts.length).toBeGreaterThanOrEqual(3);
    });

    it('should track instructionSentKeys for section-batched keys that also have an elementType (Path B1)', async () => {
      const config = makeConfig();
      const diffs = [
        makeDiff('cta.save', 'Save'),
        makeDiff('cta.cancel', 'Cancel'),
      ];
      // Context AND elementType on the same keys — both get section-batched AND
      // contribute to instructionGroupCounts.
      const keyContexts = new Map<string, KeyContext>([
        [
          'cta.save',
          {
            key: 'cta.save',
            context: 'Call-to-action row',
            occurrences: 1,
            elementType: 'button',
          },
        ],
        [
          'cta.cancel',
          {
            key: 'cta.cancel',
            context: 'Call-to-action row',
            occurrences: 1,
            elementType: 'button',
          },
        ],
      ]);
      const { mock } = captureTranslateBatch(['Speichern', 'Abbrechen']);

      const result = await makeTranslator(mock, config).translate(
        makeCtx(diffs, keyContexts)
      );

      expect(result.instructionSentKeys.has('cta.save')).toBe(true);
      expect(result.instructionSentKeys.has('cta.cancel')).toBe(true);
      expect(result.instructionGroupCounts.get('button')).toBe(2);
    });

    it('should track instructionSentKeys for per-key context keys that also have an elementType (Path B2)', async () => {
      const config = makeConfig();
      const diffs = [
        makeDiff('btn.save', 'Save'),
        makeDiff('btn.cancel', 'Cancel'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'btn.save',
          {
            key: 'btn.save',
            context: 'Save button label',
            occurrences: 1,
            elementType: 'button',
          },
        ],
        [
          'btn.cancel',
          {
            key: 'btn.cancel',
            context: 'Cancel button label',
            occurrences: 1,
            elementType: 'button',
          },
        ],
      ]);
      const { mock } = captureTranslateBatch(['Speichern', 'Abbrechen']);

      // forceBatch=false → Path B2
      const result = await makeTranslator(mock, config, false).translate(
        makeCtx(diffs, keyContexts)
      );

      expect(result.instructionSentKeys.has('btn.save')).toBe(true);
      expect(result.instructionSentKeys.has('btn.cancel')).toBe(true);
      expect(result.instructionGroupCounts.get('button')).toBe(2);
    });

    it('should include plural slot texts in per-key context calls (Path B2, forceBatch=false)', async () => {
      const config = makeConfig();
      const diffs = [
        makeDiff('btn.count', '1 click', { msgid_plural: '%d clicks' }),
        makeDiff('btn.cancel', 'Cancel'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'btn.count',
          {
            key: 'btn.count',
            context: 'Click counter label',
            occurrences: 1,
            elementType: null,
          },
        ],
        [
          'btn.cancel',
          {
            key: 'btn.cancel',
            context: 'Cancel button label',
            occurrences: 1,
            elementType: null,
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch([
        '1 Klick',
        '%d Klicks',
        'Abbrechen',
      ]);

      await makeTranslator(mock, config, false).translate(
        makeCtx(diffs, keyContexts)
      );

      // The per-key call for btn.count should include both singular and plural.
      const pluralKeyCall = calls.find(
        (c) => c.opts.context === 'Click counter label' && c.texts.length === 2
      );
      expect(pluralKeyCall).toBeDefined();
    });
  });

  // ---------------------------------------------------------------------------
  // 16. Config context overrides — single-key and multi-key paths
  // ---------------------------------------------------------------------------
  describe('config.context.overrides wiring', () => {
    it('should use config.context.overrides for a single key when it is set', async () => {
      const config = makeConfig({
        context: { overrides: { greeting: 'Override context text' } },
      } as unknown as Partial<ResolvedSyncConfig>);
      const diffs = [makeDiff('greeting', 'Hello')];
      // keyContexts has a different context — the override should win.
      const keyContexts = new Map<string, KeyContext>([
        [
          'greeting',
          {
            key: 'greeting',
            context: 'Auto-extracted context',
            occurrences: 1,
            elementType: null,
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch(['Hallo']);

      await makeTranslator(mock, config).translate(makeCtx(diffs, keyContexts));

      expect(calls[0]!.opts.context).toBe('Override context text');
    });

    it('should route override keys through per-key (Path B2) in the three-way partition', async () => {
      const config = makeConfig({
        context: { overrides: { 'nav.home': 'Override for home link' } },
      } as unknown as Partial<ResolvedSyncConfig>);
      const diffs = [
        makeDiff('nav.home', 'Home'),
        makeDiff('nav.about', 'About'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'nav.home',
          {
            key: 'nav.home',
            context: 'Auto context',
            occurrences: 1,
            elementType: null,
          },
        ],
        [
          'nav.about',
          {
            key: 'nav.about',
            context: 'Auto context',
            occurrences: 1,
            elementType: null,
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch(['Startseite', 'Über uns']);

      await makeTranslator(mock, config).translate(makeCtx(diffs, keyContexts));

      // Override key goes through per-key batch with its specific context.
      const overrideCall = calls.find(
        (c) => c.opts.context === 'Override for home link'
      );
      expect(overrideCall).toBeDefined();
      expect(overrideCall!.texts).toHaveLength(1);
    });
  });

  // ---------------------------------------------------------------------------
  // 17. Android plurals — mismatch between value and plurals array
  // ---------------------------------------------------------------------------
  describe('android plurals — no matching entry', () => {
    it('should not throw when the plurals array has no entry whose value matches diff.value', async () => {
      const config = makeConfig();
      const diffs: SyncDiff[] = [
        {
          key: 'items',
          value: 'original',
          status: 'new',
          metadata: {
            plurals: [
              { quantity: 'one', value: 'unrelated-a' },
              { quantity: 'other', value: 'unrelated-b' },
            ],
          },
        },
      ];
      const { mock } = captureTranslateBatch(['Original-DE', 'A-DE', 'B-DE']);

      const result = await makeTranslator(mock, config).translate(
        makeCtx(diffs, new Map())
      );

      // Sync proceeds — primary entry translated, no crash on the missing-primary branch.
      expect(result.targetEntries.get('items')).toBe('Original-DE');
    });
  });

  // ---------------------------------------------------------------------------
  // 18. Context-path for locales without custom-instruction support
  // ---------------------------------------------------------------------------
  describe('context paths with unsupported locale', () => {
    it('should section-batch (Path B1) without adding instruction tracking for an unsupported locale', async () => {
      const config = makeConfig({ target_locales: ['nl'] });
      const diffs = [
        makeDiff('cta.save', 'Save'),
        makeDiff('cta.cancel', 'Cancel'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'cta.save',
          {
            key: 'cta.save',
            context: 'Call-to-action row',
            occurrences: 1,
            elementType: 'button',
          },
        ],
        [
          'cta.cancel',
          {
            key: 'cta.cancel',
            context: 'Call-to-action row',
            occurrences: 1,
            elementType: 'button',
          },
        ],
      ]);
      const { mock } = captureTranslateBatch(['Opslaan', 'Annuleren']);

      const result = await makeTranslator(mock, config).translate(
        makeCtx(diffs, keyContexts, 'nl')
      );

      // 'nl' does not support custom instructions, so even though elementType is
      // present, instructionSentKeys stays empty in Path B1.
      expect(result.instructionSentKeys.size).toBe(0);
      expect(result.instructionGroupCounts.size).toBe(0);
    });

    it('should per-key (Path B2) without adding instruction tracking for an unsupported locale', async () => {
      const config = makeConfig({ target_locales: ['nl'] });
      const diffs = [
        makeDiff('btn.save', 'Save'),
        makeDiff('btn.cancel', 'Cancel'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        [
          'btn.save',
          {
            key: 'btn.save',
            context: 'Save button label',
            occurrences: 1,
            elementType: 'button',
          },
        ],
        [
          'btn.cancel',
          {
            key: 'btn.cancel',
            context: 'Cancel button label',
            occurrences: 1,
            elementType: 'button',
          },
        ],
      ]);
      const { mock } = captureTranslateBatch(['Opslaan', 'Annuleren']);

      const result = await makeTranslator(mock, config, false).translate(
        makeCtx(diffs, keyContexts, 'nl')
      );

      expect(result.instructionSentKeys.size).toBe(0);
      expect(result.instructionGroupCounts.size).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // 19. Results without billedCharacters — charactersBilled aggregation
  // ---------------------------------------------------------------------------
  describe('results without billed characters', () => {
    it('should aggregate charactersBilled=0 when translation results omit billedCharacters', async () => {
      const config = makeConfig();
      const diffs = [makeDiff('a', 'Alpha'), makeDiff('b', 'Beta')];
      const mock = createMockTranslationService({
        translateBatch: jest.fn().mockResolvedValue([
          { text: 'A', detectedSourceLanguage: 'en' }, // no billedCharacters
          { text: 'B', detectedSourceLanguage: 'en' },
        ]),
      });

      const result = await makeTranslator(mock, config).translate(
        makeCtx(diffs, new Map())
      );

      expect(result.charactersBilled).toBe(0);
      expect(result.billedPerKey.size).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // 20. Empty existing target content — treat as missing
  // ---------------------------------------------------------------------------
  describe('existing target with whitespace-only content', () => {
    it('should treat a target file whose content is whitespace as effectively empty', async () => {
      // Existing target file exists but is whitespace-only — the translator
      // should fall back to the source content as the reconstruction template.
      mockReadFile.mockResolvedValueOnce('   \n  ');

      const config = makeConfig();
      const diffs = [makeDiff('greeting', 'Hello')];
      const { mock } = captureTranslateBatch(['Hallo']);
      const parser = makeParser();

      const ctx: LocaleTranslatorContext = {
        ...makeCtx(diffs, new Map()),
        parser,
      };
      ctx.content = '{}'; // source content used as fallback template

      await makeTranslator(mock, config).translate(ctx);

      // reconstruct sees the source content as the template (whitespace target discarded).
      expect(parser.reconstruct).toHaveBeenCalledWith('{}', expect.any(Array));
    });
  });

  // ---------------------------------------------------------------------------
  // 14a. Containment ordering — assertPathWithinRoot runs before any target I/O
  // ---------------------------------------------------------------------------
  describe('target-file handling — containment ordering', () => {
    it('should assert containment before reading the target or writing the backup', async () => {
      const order: string[] = [];
      mockAssertPathWithinRoot.mockImplementation(() => {
        order.push('assert');
      });
      mockReadFile.mockImplementation(() => {
        order.push('read');
        return Promise.resolve('{"prior":"X"}');
      });
      const copyFileSpy = fs.promises.copyFile as jest.MockedFunction<
        typeof fs.promises.copyFile
      >;
      copyFileSpy.mockImplementation(() => {
        order.push('copy');
        return Promise.resolve();
      });

      const config = makeConfig();
      const diffs = [makeDiff('greeting', 'Hello')];
      const { mock } = captureTranslateBatch(['Hallo']);

      await makeTranslator(mock, config).translate(makeCtx(diffs, new Map()));

      expect(order).toContain('assert');
      expect(order).toContain('read');
      expect(order).toContain('copy');
      expect(order.indexOf('assert')).toBeLessThan(order.indexOf('read'));
      expect(order.indexOf('assert')).toBeLessThan(order.indexOf('copy'));
    });

    it('should neither read the target nor write a backup when containment fails', async () => {
      mockAssertPathWithinRoot.mockImplementation(() => {
        throw new Error('Target path escapes project root: /evil/de.json');
      });
      const copyFileSpy = fs.promises.copyFile as jest.MockedFunction<
        typeof fs.promises.copyFile
      >;

      const config = makeConfig();
      const diffs = [makeDiff('greeting', 'Hello')];
      const { mock } = captureTranslateBatch(['Hallo']);

      await expect(
        makeTranslator(mock, config).translate(makeCtx(diffs, new Map()))
      ).rejects.toThrow(/escapes project root/);
      expect(mockReadFile).not.toHaveBeenCalled();
      expect(copyFileSpy).not.toHaveBeenCalled();
      expect(mockAtomicWriteFile).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // 14b. Backup failure handling — Logger.warn, sync continues
  // ---------------------------------------------------------------------------
  describe('target-file handling — backup failure', () => {
    it('should warn and continue when .bak copyFile rejects', async () => {
      mockReadFile.mockResolvedValueOnce('{"prior":"X"}');
      const copyFileSpy = fs.promises.copyFile as jest.MockedFunction<
        typeof fs.promises.copyFile
      >;
      copyFileSpy.mockRejectedValueOnce(new Error('EACCES: permission denied'));

      const config = makeConfig();
      const diffs = [makeDiff('greeting', 'Hello')];
      const { mock } = captureTranslateBatch(['Hallo']);

      // Should not throw; backup failure is logged, sync proceeds.
      await expect(
        makeTranslator(mock, config).translate(makeCtx(diffs, new Map()))
      ).resolves.toBeDefined();
      expect(copyFileSpy).toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // 14c. Locale without instruction support — falls through to plain batch
  // ---------------------------------------------------------------------------
  describe('locales without custom-instruction support', () => {
    it('should fall through to plain batch for elementType-tagged keys when locale is unsupported', async () => {
      const config = makeConfig({ target_locales: ['nl'] });
      const diffs = [
        makeDiff('cta.save', 'Save'),
        makeDiff('plain.key', 'Plain'),
      ];
      const keyContexts = new Map<string, KeyContext>([
        // cta.save has elementType but 'nl' does not support instructions
        [
          'cta.save',
          {
            key: 'cta.save',
            context: '',
            occurrences: 1,
            elementType: 'button',
          },
        ],
      ]);
      const { mock, calls } = captureTranslateBatch(['Opslaan', 'Eenvoudig']);

      await makeTranslator(mock, config).translate(
        makeCtx(diffs, keyContexts, 'nl')
      );

      // No call should carry customInstructions because 'nl' is unsupported.
      const instructionCall = calls.find(
        (c) =>
          Array.isArray(c.opts.customInstructions) &&
          c.opts.customInstructions.length > 0
      );
      expect(instructionCall).toBeUndefined();
      // Both keys land in a single plain batch.
      expect(calls).toHaveLength(1);
      expect(calls[0]!.texts).toHaveLength(2);
    });
  });

  // ---------------------------------------------------------------------------
  // 14d. Android-plurals metadata round-trip
  // ---------------------------------------------------------------------------
  describe('android-plurals metadata', () => {
    it('should write the translated text back into the matching plurals entry by value', async () => {
      const config = makeConfig();
      const diffs: SyncDiff[] = [
        {
          key: 'items',
          value: '1 item',
          status: 'new',
          metadata: {
            plurals: [
              { quantity: 'one', value: '1 item' },
              { quantity: 'other', value: '%d items' },
            ],
          },
        },
      ];
      const { mock } = captureTranslateBatch(['1 Element']);

      const result = await makeTranslator(mock, config).translate(
        makeCtx(diffs, new Map())
      );

      // targetEntries reflects the translation for the primary key
      expect(result.targetEntries.get('items')).toBe('1 Element');
    });
  });

  // ---------------------------------------------------------------------------
  // 15. Multi-locale reconstruct — locale argument passed through
  // ---------------------------------------------------------------------------
  describe('multi-locale reconstruct', () => {
    it('should pass locale as the third reconstruct() argument when isMultiLocale is true', async () => {
      const config = makeConfig();
      const diffs = [makeDiff('greeting', 'Hello')];
      const { mock } = captureTranslateBatch(['Hallo']);
      const parser = makeParser();

      const ctx: LocaleTranslatorContext = {
        ...makeCtx(diffs, new Map()),
        parser,
        isMultiLocale: true,
      };

      await makeTranslator(mock, config).translate(ctx);

      expect(parser.reconstruct).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Array),
        'de'
      );
    });
  });

  // ---------------------------------------------------------------------------
  // 16. Validation gate — error-severity translations are withheld
  // ---------------------------------------------------------------------------
  describe('validation gate', () => {
    function writtenKeys(parser: FormatParser): string[] {
      const call = (parser.reconstruct as jest.Mock).mock.calls[0];
      const entries = call?.[1] as Array<{ key: string }> | undefined;
      return (entries ?? []).map((e) => e.key);
    }

    function validatingConfig(): ResolvedSyncConfig {
      return makeConfig({
        validation: { validate_after_sync: true, check_placeholders: true },
      });
    }

    it('should keep an error-severity translation out of the written file', async () => {
      mockValidateBatch.mockReturnValueOnce([
        {
          key: 'a',
          source: 'Alpha',
          translation: 'A',
          severity: 'pass',
          issues: [],
        },
        {
          key: 'b',
          source: 'Beta {name}',
          translation: 'B',
          severity: 'error',
          issues: [
            {
              check: 'placeholders',
              severity: 'error',
              message: 'Missing placeholders in translation: {name}',
            },
          ],
        },
      ]);

      const diffs = [makeDiff('a', 'Alpha'), makeDiff('b', 'Beta {name}')];
      const { mock } = captureTranslateBatch(['A', 'B']);
      const parser = makeParser();

      const result = await makeTranslator(mock, validatingConfig()).translate({
        ...makeCtx(diffs, new Map()),
        parser,
      });

      expect(writtenKeys(parser)).toEqual(['a']);
      expect(result.targetEntries.has('b')).toBe(false);
    });

    it('should record an error-severity key as failed rather than translated', async () => {
      mockValidateBatch.mockReturnValueOnce([
        {
          key: 'a',
          source: 'Alpha',
          translation: 'A',
          severity: 'pass',
          issues: [],
        },
        {
          key: 'b',
          source: 'Beta {name}',
          translation: 'B',
          severity: 'error',
          issues: [
            {
              check: 'placeholders',
              severity: 'error',
              message: 'Missing placeholders in translation: {name}',
            },
          ],
        },
      ]);

      const diffs = [makeDiff('a', 'Alpha'), makeDiff('b', 'Beta {name}')];
      const { mock } = captureTranslateBatch(['A', 'B']);

      const result = await makeTranslator(mock, validatingConfig()).translate(
        makeCtx(diffs, new Map())
      );

      expect(result.successfulKeys).toEqual(['a']);
      expect(result.fileResult.translated).toBe(1);
      expect(result.fileResult.failed).toBe(1);
    });

    it('should keep the previous target translation for a withheld key', async () => {
      mockValidateBatch.mockReturnValueOnce([
        {
          key: 'b',
          source: 'Beta {name}',
          translation: 'B',
          severity: 'error',
          issues: [
            {
              check: 'placeholders',
              severity: 'error',
              message: 'Missing placeholders in translation: {name}',
            },
          ],
        },
      ]);

      // Stale, not new: a key the target already has a translation for is only
      // re-translated when its source changed, so that is the status from which
      // a withholding is reachable.
      const diffs: SyncDiff[] = [
        { key: 'b', value: 'Beta {name}', status: 'stale' },
      ];
      const { mock } = captureTranslateBatch(['B']);
      const parser = makeParser();

      const result = await makeTranslator(mock, validatingConfig()).translate({
        ...makeCtx(diffs, new Map()),
        parser,
        existingTargetEntries: new Map([
          ['de', new Map([['b', 'Beta {name} auf Deutsch']])],
        ]),
      });

      const entries = (parser.reconstruct as jest.Mock).mock
        .calls[0]![1] as Array<{ key: string; translation: string }>;
      expect(entries).toEqual([
        expect.objectContaining({
          key: 'b',
          translation: 'Beta {name} auf Deutsch',
        }),
      ]);
      // Preserved for the file, but not a success: the lock must retry it.
      expect(result.successfulKeys).toEqual([]);
      expect(result.fileResult.failed).toBe(1);
    });

    it('should still write a warn-severity translation', async () => {
      mockValidateBatch.mockReturnValueOnce([
        {
          key: 'a',
          source: 'Alpha <b>bold</b>',
          translation: 'A',
          severity: 'warn',
          issues: [
            {
              check: 'html-tags',
              severity: 'warn',
              message: 'Missing HTML tags in translation: <b>',
            },
          ],
        },
      ]);

      const diffs = [makeDiff('a', 'Alpha <b>bold</b>')];
      const { mock } = captureTranslateBatch(['A']);
      const parser = makeParser();

      const result = await makeTranslator(mock, validatingConfig()).translate({
        ...makeCtx(diffs, new Map()),
        parser,
      });

      expect(writtenKeys(parser)).toEqual(['a']);
      expect(result.successfulKeys).toEqual(['a']);
      expect(result.fileResult.failed).toBe(0);
    });

    it('should name the withheld keys in a warning', async () => {
      mockValidateBatch.mockReturnValueOnce([
        {
          key: 'b',
          source: 'Beta {name}',
          translation: 'B',
          severity: 'error',
          issues: [
            {
              check: 'placeholders',
              severity: 'error',
              message: 'Missing placeholders in translation: {name}',
            },
          ],
        },
      ]);

      const diffs = [makeDiff('b', 'Beta {name}')];
      const { mock } = captureTranslateBatch(['B']);

      await makeTranslator(mock, validatingConfig()).translate(
        makeCtx(diffs, new Map())
      );

      const warnings = (Logger.warn as jest.Mock).mock.calls
        .map((c) => String(c[0]))
        .join('\n');
      expect(warnings).toContain('"b"');
      expect(warnings).toContain('Missing placeholders in translation: {name}');
      expect(warnings).toContain('check_placeholders');
    });

    it('should hand a withheld entry over without plural forms so the target keeps its own', async () => {
      mockValidateBatch.mockReturnValueOnce([
        {
          key: 'items',
          source: '1 item',
          translation: '1 Element',
          severity: 'error',
          issues: [
            {
              check: 'placeholders',
              severity: 'error',
              message: 'Missing placeholders in translation: %d',
            },
          ],
        },
      ]);

      const diffs: SyncDiff[] = [
        {
          key: 'items',
          value: '1 item',
          status: 'new',
          metadata: {
            plurals: [
              { quantity: 'one', value: '1 item' },
              { quantity: 'other', value: '%d items' },
            ],
          },
        },
      ];
      const { mock } = captureTranslateBatch(['1 Element', '%d Elemente']);
      const parser = makeParser();

      await makeTranslator(mock, validatingConfig()).translate({
        ...makeCtx(diffs, new Map()),
        parser,
        existingTargetEntries: new Map([
          ['de', new Map([['items', '1 Element (vorher)']])],
        ]),
      });

      const entries = (parser.reconstruct as jest.Mock).mock
        .calls[0]![1] as Array<{
        key: string;
        translation: string;
        metadata?: Record<string, unknown>;
      }>;
      expect(entries).toHaveLength(1);
      // The extracted payload holds the source-language items, and the fresh
      // translation was withheld — handing either over would replace the
      // target's own forms. Without the payload the parser keeps them.
      expect(entries[0]!.metadata?.['plurals']).toBeUndefined();
      expect(entries[0]!.translation).toBe('1 Element (vorher)');
    });

    it('should validate the new-locale backfill batch and withhold its errors', async () => {
      mockValidateBatch.mockReturnValueOnce([
        {
          key: 'c',
          source: 'Gamma {count}',
          translation: 'C',
          severity: 'error',
          issues: [
            {
              check: 'placeholders',
              severity: 'error',
              message: 'Missing placeholders in translation: {count}',
            },
          ],
        },
      ]);

      const diffs: SyncDiff[] = [
        { key: 'c', value: 'Gamma {count}', status: 'current' },
      ];
      const { mock } = captureTranslateBatch(['C']);
      const parser = makeParser();

      const result = await makeTranslator(mock, validatingConfig()).translate({
        ...makeCtx(diffs, new Map()),
        parser,
      });

      expect(mockValidateBatch).toHaveBeenCalledTimes(1);
      expect(writtenKeys(parser)).toEqual([]);
      expect(result.successfulKeys).toEqual([]);
      expect(result.validationErrors).toBe(1);
      expect(result.fileResult.failed).toBe(1);
    });
  });

  describe('ICU messages', () => {
    it('should not submit an internal ICU marker as a translatable text', async () => {
      const diffs = [
        makeDiff('greeting', 'Hello'),
        makeDiff('items', '{n, plural, one {# item} other {# items}}'),
      ];
      const { mock, calls } = captureTranslateBatch([]);

      await makeTranslator(mock, makeConfig(), true).translate(
        makeCtx(diffs, new Map())
      );

      const sent = calls.flatMap((c) => c.texts);
      expect(sent.some((t) => t.includes('__ICU_PLACEHOLDER_'))).toBe(false);
      // The branches still go out, one segment each.
      expect(sent).toContain('__VAR_HASH_0__ item');
      expect(sent).toContain('__VAR_HASH_0__ items');
    });

    it('should protect every ICU block in a message, not only the first', async () => {
      const diffs = [
        makeDiff(
          'both',
          'You have {n, plural, one {# item} other {# items}} and ' +
            '{m, plural, one {# gift} other {# gifts}} waiting.'
        ),
      ];
      const { mock, calls } = captureTranslateBatch([]);

      await makeTranslator(mock, makeConfig(), true).translate(
        makeCtx(diffs, new Map())
      );

      const sent = calls.flatMap((c) => c.texts);
      expect(sent.some((t) => t.includes('plural'))).toBe(false);
      expect(sent.some((t) => t.includes('other {'))).toBe(false);
    });
  });
  // -------------------------------------------------------------------------
  // 16. A key the write did not land
  // -------------------------------------------------------------------------

  describe('a key reconstruct did not write', () => {
    /** A parser that writes every entry except the ones named. */
    function droppingParser(...dropped: string[]): FormatParser {
      return makeParser({
        reconstruct: jest.fn((_content: string, entries: TranslatedEntry[]) =>
          JSON.stringify(
            Object.fromEntries(
              entries
                .filter((e) => !dropped.includes(e.key))
                .map((e) => [e.key, e.translation])
            )
          )
        ),
      });
    }

    it('should not report a dropped key as translated', async () => {
      const diffs = [makeDiff('a', 'Alpha'), makeDiff('b', 'Beta')];
      const { mock } = captureTranslateBatch(['A', 'B']);
      const ctx = { ...makeCtx(diffs, new Map()), parser: droppingParser('b') };

      const result = await makeTranslator(mock, makeConfig()).translate(ctx);

      expect(result.successfulKeys).toEqual(['a']);
      expect(result.fileResult.translated).toBe(1);
      expect(result.fileResult.failed).toBe(1);
      expect(result.targetEntries.has('b')).toBe(false);
    });

    it('should warn naming the file, the locale and the key', async () => {
      const diffs = [makeDiff('a', 'Alpha'), makeDiff('b', 'Beta')];
      const { mock } = captureTranslateBatch(['A', 'B']);
      const ctx = { ...makeCtx(diffs, new Map()), parser: droppingParser('b') };

      await makeTranslator(mock, makeConfig()).translate(ctx);

      const warning = (Logger.warn as jest.Mock).mock.calls
        .map((c) => String(c[0]))
        .find((m) => m.includes('"b"'));
      expect(warning).toContain('de');
      expect(warning).toContain('locales/de.json');
    });

    it('should still record the keys that were written', async () => {
      const diffs = [
        makeDiff('a', 'Alpha'),
        makeDiff('b', 'Beta'),
        makeDiff('c', 'Gamma'),
      ];
      const { mock } = captureTranslateBatch(['A', 'B', 'C']);
      const ctx = { ...makeCtx(diffs, new Map()), parser: droppingParser('b') };

      const result = await makeTranslator(mock, makeConfig()).translate(ctx);

      expect(result.successfulKeys.sort()).toEqual(['a', 'c']);
      expect(result.targetEntries.get('a')).toBe('A');
      expect(result.targetEntries.get('c')).toBe('C');
    });

    it('should report every key unwritten when the file it wrote cannot be read back', async () => {
      const diffs = [makeDiff('a', 'Alpha')];
      const { mock } = captureTranslateBatch(['A']);
      const ctx = {
        ...makeCtx(diffs, new Map()),
        parser: makeParser({
          reconstruct: jest.fn().mockReturnValue('not json at all'),
        }),
      };

      const result = await makeTranslator(mock, makeConfig()).translate(ctx);

      expect(result.successfulKeys).toEqual([]);
      expect(result.fileResult.failed).toBe(1);
    });

    it('should record a key whose translation is deliberately empty', async () => {
      const diffs = [makeDiff('a', 'Alpha')];
      const { mock } = captureTranslateBatch(['']);
      const ctx = makeCtx(diffs, new Map());

      const result = await makeTranslator(mock, makeConfig()).translate(ctx);

      expect(result.successfulKeys).toEqual(['a']);
      expect(result.fileResult.failed).toBe(0);
    });
  });

  describe('context from the source file (FormatJS descriptions)', () => {
    const fileContexts = new Map<string, KeyContext>([
      [
        'app.save',
        {
          key: 'app.save',
          context: 'Toolbar button that saves the document',
          occurrences: 0,
          fromSourceFile: true,
        },
      ],
      [
        'app.cancel',
        {
          key: 'app.cancel',
          context: 'Dialog button that discards changes',
          occurrences: 0,
          fromSourceFile: true,
        },
      ],
    ]);
    const diffs = () => [
      makeDiff('app.save', 'Save'),
      makeDiff('app.cancel', 'Cancel'),
      makeDiff('app.title', 'Title'),
    ];

    it('sends each key with its own context instead of a section context', async () => {
      const { mock, calls } = captureTranslateBatch([
        'Speichern',
        'Abbrechen',
        'Titel',
      ]);

      const result = await makeTranslator(mock, makeConfig()).translate(
        makeCtx(diffs(), fileContexts)
      );

      const byText = new Map(calls.map((c) => [c.texts.join('|'), c.opts]));
      expect(byText.get('Save')?.context).toBe(
        'Toolbar button that saves the document'
      );
      expect(byText.get('Cancel')?.context).toBe(
        'Dialog button that discards changes'
      );
      expect(byText.get('Title')?.context).toBeUndefined();
      expect(calls.some((c) => c.opts.context?.includes('section'))).toBe(
        false
      );
      expect([...result.contextSentKeys].sort()).toEqual([
        'app.cancel',
        'app.save',
      ]);
    });

    it('lets a config override replace the file context', async () => {
      const { mock, calls } = captureTranslateBatch(['S', 'A', 'T']);

      await makeTranslator(
        mock,
        makeConfig({
          context: { enabled: false, overrides: { 'app.save': 'Override' } },
        })
      ).translate(makeCtx(diffs(), fileContexts));

      const save = calls.find((c) => c.texts.join('|') === 'Save');
      expect(save?.opts.context).toBe('Override');
    });

    it('sends no context under --batch', async () => {
      const { mock, calls } = captureTranslateBatch(['S', 'A', 'T']);

      await makeTranslator(mock, makeConfig(), true).translate(
        makeCtx(diffs(), fileContexts)
      );

      expect(calls).toHaveLength(1);
      expect(calls[0]!.opts.context).toBeUndefined();
    });

    describe('for a locale whose target file lacks the keys', () => {
      const currentDiffs = (): SyncDiff[] =>
        diffs().map((d) => ({ ...d, status: 'current' as const }));

      it('sends each key with its own context', async () => {
        const { mock, calls } = captureTranslateBatch([]);

        const result = await makeTranslator(mock, makeConfig()).translate(
          makeCtx(currentDiffs(), fileContexts)
        );

        const byText = new Map(calls.map((c) => [c.texts.join('|'), c.opts]));
        expect(byText.get('Save')?.context).toBe(
          'Toolbar button that saves the document'
        );
        expect(byText.get('Cancel')?.context).toBe(
          'Dialog button that discards changes'
        );
        expect(byText.get('Title')?.context).toBeUndefined();
        expect([...result.contextSentKeys].sort()).toEqual([
          'app.cancel',
          'app.save',
        ]);
        expect(result.fileResult.translated).toBe(3);
      });

      it('lets a config override replace the file context', async () => {
        const { mock, calls } = captureTranslateBatch([]);

        await makeTranslator(
          mock,
          makeConfig({
            context: { enabled: false, overrides: { 'app.save': 'Override' } },
          })
        ).translate(makeCtx(currentDiffs(), fileContexts));

        const save = calls.find((c) => c.texts.join('|') === 'Save');
        expect(save?.opts.context).toBe('Override');
      });

      it('sends no context under --batch', async () => {
        const { mock, calls } = captureTranslateBatch([]);

        const result = await makeTranslator(mock, makeConfig(), true).translate(
          makeCtx(currentDiffs(), fileContexts)
        );

        const withTexts = calls.filter((c) => c.texts.length > 0);
        expect(withTexts).toHaveLength(1);
        expect(withTexts[0]!.opts.context).toBeUndefined();
        expect(result.contextSentKeys.size).toBe(0);
      });
    });
  });
});
