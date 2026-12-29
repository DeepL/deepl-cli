/**
 * Integration tests for the `formatjs` bucket: `formatjs extract` output run
 * through SyncService against a nock-recorded DeepL API.
 *
 * The recorded requests are the evidence that a description is never sent as
 * text to translate and does reach the API as that key's `context`.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

jest.unmock('fast-glob');

import nock from 'nock';
import { withRequestBody } from '../helpers/nock-setup';

import { loadSyncConfig } from '../../src/sync/sync-config';
import { LOCK_FILE_NAME } from '../../src/sync/types';
import { createSyncHarness, writeSyncConfig } from '../helpers/sync-harness';
import { DEEPL_FREE_API_URL } from '../helpers/nock-setup';

interface RecordedRequest {
  texts: string[];
  context: string | null;
}

const SOURCE = {
  'app.greeting': {
    defaultMessage: 'Hello, {name}!',
    description: 'Greeting on the dashboard header',
  },
  'app.save': {
    defaultMessage: 'Save',
    description: 'Toolbar button that saves the document',
  },
  'app.title': {
    defaultMessage: 'Welcome',
  },
};

describe('sync formatjs bucket', () => {
  let tmpDir: string;
  let harness: ReturnType<typeof createSyncHarness>;
  let requests: RecordedRequest[];

  const sourcePath = () => path.join(tmpDir, 'lang', 'en.json');
  const targetPath = () => path.join(tmpDir, 'lang', 'de.json');

  function writeSource(data: unknown): void {
    fs.mkdirSync(path.dirname(sourcePath()), { recursive: true });
    fs.writeFileSync(sourcePath(), JSON.stringify(data, null, 2) + '\n');
  }

  function configure(
    bucket: 'formatjs' | 'json',
    targetLocales: string[] = ['de']
  ): void {
    writeSyncConfig(tmpDir, {
      targetLocales,
      buckets: { [bucket]: { include: ['lang/en.json'] } },
    });
  }

  /** Answer every /v2/translate call with "DE:<text>", recording each one. */
  function recordTranslations(): nock.Scope {
    return nock(DEEPL_FREE_API_URL)
      .post('/v2/translate')
      .times(20)
      .reply(
        200,
        withRequestBody((_uri, body) => {
          const params = new URLSearchParams(String(body));
          const texts = params.getAll('text');
          requests.push({ texts, context: params.get('context') });
          return {
            translations: texts.map((text) => ({
              text: `DE:${text}`,
              detected_source_language: 'EN',
              billed_characters: text.length,
            })),
          };
        })
      );
  }

  function readTarget(): Record<string, Record<string, unknown>> {
    return JSON.parse(fs.readFileSync(targetPath(), 'utf-8')) as Record<
      string,
      Record<string, unknown>
    >;
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepl-sync-formatjs-'));
    harness = createSyncHarness({ parsers: ['formatjs', 'json'] });
    requests = [];
  });

  afterEach(() => {
    harness.cleanup();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    nock.cleanAll();
  });

  it('sends only defaultMessage as text and each description as that key context', async () => {
    writeSource(SOURCE);
    configure('formatjs');
    recordTranslations();

    const result = await harness.syncService.sync(await loadSyncConfig(tmpDir));

    expect(result.success).toBe(true);
    expect(result.newKeys).toBe(3);

    const allTexts = requests.flatMap((r) => r.texts);
    expect(allTexts).toHaveLength(3);
    for (const text of allTexts) {
      expect(text).not.toContain('Greeting on the dashboard header');
      expect(text).not.toContain('Toolbar button');
    }

    const contextFor = (text: string) =>
      requests.find((r) => r.texts.some((t) => t.includes(text)))?.context;
    expect(contextFor('Hello')).toBe('Greeting on the dashboard header');
    expect(contextFor('Save')).toBe('Toolbar button that saves the document');
    expect(contextFor('Welcome')).toBeNull();
    // Described keys go one per request: the API applies `context` to every
    // text in a request, and the two descriptions differ.
    expect(requests.find((r) => r.texts.includes('Save'))!.texts).toEqual([
      'Save',
    ]);
  });

  it('writes the target in the source shape with descriptions unchanged', async () => {
    writeSource(SOURCE);
    configure('formatjs');
    recordTranslations();

    await harness.syncService.sync(await loadSyncConfig(tmpDir));

    expect(readTarget()).toEqual({
      'app.greeting': {
        defaultMessage: 'DE:Hello, {name}!',
        description: 'Greeting on the dashboard header',
      },
      'app.save': {
        defaultMessage: 'DE:Save',
        description: 'Toolbar button that saves the document',
      },
      'app.title': { defaultMessage: 'DE:Welcome' },
    });
    const lock = JSON.parse(
      fs.readFileSync(path.join(tmpDir, LOCK_FILE_NAME), 'utf-8')
    ) as { entries: Record<string, Record<string, unknown>> };
    expect(Object.keys(lock.entries['lang/en.json']!).sort()).toEqual([
      'app.greeting',
      'app.save',
      'app.title',
    ]);
  });

  it('translates a file without descriptions in one batch with no context', async () => {
    writeSource({
      'app.a': { defaultMessage: 'Alpha' },
      'app.b': { defaultMessage: 'Beta' },
    });
    configure('formatjs');
    recordTranslations();

    await harness.syncService.sync(await loadSyncConfig(tmpDir));

    expect(requests).toEqual([{ texts: ['Alpha', 'Beta'], context: null }]);
    expect(readTarget()).toEqual({
      'app.a': { defaultMessage: 'DE:Alpha' },
      'app.b': { defaultMessage: 'DE:Beta' },
    });
  });

  it('leaves a project on the json bucket translating descriptions, as before', async () => {
    writeSource(SOURCE);
    configure('json');
    recordTranslations();

    await harness.syncService.sync(await loadSyncConfig(tmpDir));

    expect(requests.flatMap((r) => r.texts)).toContain(
      'Greeting on the dashboard header'
    );
    expect(readTarget()['app.greeting']!['description']).toBe(
      'DE:Greeting on the dashboard header'
    );
  });

  it('sends descriptions when a target locale is added after the first sync', async () => {
    writeSource(SOURCE);
    configure('formatjs');
    recordTranslations();
    await harness.syncService.sync(await loadSyncConfig(tmpDir));
    requests = [];
    nock.cleanAll();
    configure('formatjs', ['de', 'fr']);
    recordTranslations();

    const result = await harness.syncService.sync(await loadSyncConfig(tmpDir));

    expect(result.success).toBe(true);
    expect(requests.flatMap((r) => r.texts)).toHaveLength(3);
    const contextFor = (text: string) =>
      requests.find((r) => r.texts.includes(text))?.context;
    expect(contextFor('Save')).toBe('Toolbar button that saves the document');
    expect(contextFor('Welcome')).toBeNull();
    expect(requests.find((r) => r.texts.includes('Save'))!.texts).toEqual([
      'Save',
    ]);
  });

  describe('switching an existing json bucket to formatjs', () => {
    beforeEach(async () => {
      writeSource(SOURCE);
      configure('json');
      recordTranslations();
      await harness.syncService.sync(await loadSyncConfig(tmpDir));
      requests = [];
      nock.cleanAll();
      configure('formatjs');
    });

    it('reports drift under --frozen until the next sync, and writes nothing', async () => {
      const before = fs.readFileSync(targetPath(), 'utf-8');

      const frozen = await harness.syncService.sync(
        await loadSyncConfig(tmpDir),
        { frozen: true }
      );

      expect(frozen.driftDetected).toBe(true);
      expect(requests).toEqual([]);
      expect(fs.readFileSync(targetPath(), 'utf-8')).toBe(before);
    });

    it('restores source descriptions and keeps translations without re-translating', async () => {
      recordTranslations();

      const result = await harness.syncService.sync(
        await loadSyncConfig(tmpDir)
      );

      expect(result.success).toBe(true);
      expect(requests).toEqual([]);
      expect(readTarget()).toEqual({
        'app.greeting': {
          defaultMessage: 'DE:Hello, {name}!',
          description: 'Greeting on the dashboard header',
        },
        'app.save': {
          defaultMessage: 'DE:Save',
          description: 'Toolbar button that saves the document',
        },
        'app.title': { defaultMessage: 'DE:Welcome' },
      });

      const frozen = await harness.syncService.sync(
        await loadSyncConfig(tmpDir),
        { frozen: true }
      );
      expect(frozen.driftDetected).toBe(false);
    });
  });
});
