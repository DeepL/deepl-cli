/**
 * Integration tests for `deepl sync --frozen` and `--dry-run` with no API key.
 *
 * Both are built through the real service factory with a key-less config, and
 * nock records every request that reaches the network layer, so "makes no API
 * request" is asserted rather than assumed.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

jest.unmock('fast-glob');

import nock from 'nock';

import { createSyncCommand } from '../../src/cli/commands/service-factory';
import { DeepLClient } from '../../src/api/deepl-client';
import { AuthError } from '../../src/utils/errors';
import { Logger } from '../../src/utils/logger';
import { computeSourceHash } from '../../src/sync/sync-lock';
import { seedLockFile, writeSyncConfig } from '../helpers/sync-harness';
import { DEEPL_FREE_API_URL } from '../helpers/nock-setup';
import { createMockConfigService } from '../helpers/mock-factories';

function lockEntry(value: string) {
  const hash = computeSourceHash(value, undefined);
  return {
    source_hash: hash,
    source_text: value,
    translations: {
      de: {
        hash,
        translated_at: new Date(0).toISOString(),
        status: 'translated' as const,
      },
    },
  };
}

describe('sync without an API key', () => {
  let tmpDir: string;
  let originalCwd: string;
  let savedKey: string | undefined;
  let requests: string[];
  let warnings: string[];
  let warnSpy: jest.SpyInstance;
  let infoSpy: jest.SpyInstance;
  let createClient: jest.Mock;

  function configService(apiKey: string | undefined) {
    return createMockConfigService({
      get: jest.fn(() => ({
        auth: {},
        api: { baseUrl: '', usePro: false },
        defaults: {
          targetLangs: [],
          formality: 'default',
          preserveFormatting: false,
        },
        cache: { enabled: false },
        output: { format: 'text', color: true },
        proxy: {},
      })) as never,
      getValue: jest.fn((key: string) =>
        key === 'auth.apiKey' ? apiKey : undefined
      ) as never,
    });
  }

  async function syncCommand(apiKey?: string) {
    return createSyncCommand(
      {
        createDeepLClient: createClient,
        getConfigService: () => configService(apiKey),
        getCacheService: () => Promise.resolve(undefined),
      },
      { deferClient: true }
    );
  }

  function writeProject(translation?: Record<string, unknown>): void {
    writeSyncConfig(tmpDir, {
      targetLocales: ['de'],
      buckets: { json: { include: ['locales/en.json'] } },
      ...(translation ? { translation } : {}),
    });
    fs.mkdirSync(path.join(tmpDir, 'locales'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'locales', 'en.json'),
      JSON.stringify({ hello: 'Hello' })
    );
  }

  function makeClean(): void {
    fs.writeFileSync(
      path.join(tmpDir, 'locales', 'de.json'),
      JSON.stringify({ hello: 'Hallo' })
    );
    seedLockFile(tmpDir, {
      entries: { 'locales/en.json': { hello: lockEntry('Hello') } },
    });
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepl-sync-keyless-'));
    originalCwd = process.cwd();
    process.chdir(tmpDir);
    savedKey = process.env['DEEPL_API_KEY'];
    delete process.env['DEEPL_API_KEY'];
    requests = [];
    nock.emitter.on('no match', (req: Request) => {
      const url = new URL(req.url);
      requests.push(`${url.pathname}${url.search}`);
    });
    warnings = [];
    warnSpy = jest
      .spyOn(Logger, 'warn')
      .mockImplementation((...args: unknown[]) => {
        warnings.push(args.map(String).join(' '));
      });
    infoSpy = jest.spyOn(Logger, 'info').mockImplementation(() => {});
    createClient = jest.fn(() =>
      Promise.reject(new AuthError('API key not set'))
    );
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (savedKey !== undefined) process.env['DEEPL_API_KEY'] = savedKey;
    nock.emitter.removeAllListeners('no match');
    nock.cleanAll();
    warnSpy.mockRestore();
    infoSpy.mockRestore();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    process.exitCode = undefined;
  });

  describe('--frozen', () => {
    const references = {
      glossary: 'Product terms',
      translation_memory: 'Product TM',
    };

    it('should pass a clean project with no request and no client', async () => {
      writeProject(references);
      makeClean();

      const result = await (await syncCommand()).run({ frozen: true });

      expect(result.driftDetected).toBe(false);
      expect(requests).toEqual([]);
      expect(createClient).not.toHaveBeenCalled();
    });

    it('should report drift with no request and no client', async () => {
      writeProject(references);

      const result = await (await syncCommand()).run({ frozen: true });

      expect(result.driftDetected).toBe(true);
      expect(result.newKeys).toBe(1);
      expect(requests).toEqual([]);
      expect(createClient).not.toHaveBeenCalled();
    });

    it('should not manage auto glossaries', async () => {
      writeProject({ glossary: 'auto' });
      makeClean();

      await (await syncCommand()).run({ frozen: true });

      expect(requests).toEqual([]);
      expect(createClient).not.toHaveBeenCalled();
    });
  });

  describe('--dry-run', () => {
    it('should estimate with no request and name the checks it skipped', async () => {
      writeProject({
        glossary: 'Product terms',
        translation_memory: 'Product TM',
        locale_overrides: { de: { glossary: 'German terms' } },
      });

      const result = await (await syncCommand()).run({ dryRun: true });

      expect(result.estimatedCharacters).toBe('Hello'.length);
      expect(requests).toEqual([]);
      expect(createClient).not.toHaveBeenCalled();
      const note = warnings.find((w) => w.includes('No API key'));
      expect(note).toContain('translation.glossary "Product terms"');
      expect(note).toContain('translation.translation_memory "Product TM"');
      expect(note).toContain(
        'translation.locale_overrides.de.glossary "German terms"'
      );
    });

    it('should say nothing about skipped checks when none apply', async () => {
      writeProject();

      await (await syncCommand()).run({ dryRun: true });

      expect(warnings.filter((w) => w.includes('No API key'))).toEqual([]);
      expect(requests).toEqual([]);
    });

    it('should still resolve the glossary when a key is configured', async () => {
      writeProject({ glossary: 'Product terms' });
      const scope = nock(DEEPL_FREE_API_URL)
        .get('/v3/glossaries')
        .reply(200, {
          glossaries: [
            {
              glossary_id: 'g-1',
              name: 'Product terms',
              dictionaries: [
                { source_lang: 'en', target_lang: 'de', entry_count: 1 },
              ],
              creation_time: new Date(0).toISOString(),
            },
          ],
        });
      createClient.mockImplementation(() =>
        Promise.resolve(new DeepLClient('test-key:fx', { maxRetries: 0 }))
      );

      await (await syncCommand('test-key:fx')).run({ dryRun: true });

      expect(scope.isDone()).toBe(true);
      expect(createClient).toHaveBeenCalledTimes(1);
      expect(warnings.filter((w) => w.includes('No API key'))).toEqual([]);
    });
  });

  describe('--frozen --dry-run', () => {
    const references = {
      glossary: 'Product terms',
      translation_memory: 'Product TM',
    };

    it('should not warn about a missing key when a key is configured', async () => {
      writeProject(references);
      makeClean();
      createClient.mockImplementation(() =>
        Promise.resolve(new DeepLClient('test-key:fx', { maxRetries: 0 }))
      );

      await (
        await syncCommand('test-key:fx')
      ).run({ frozen: true, dryRun: true });

      expect(requests).toEqual([]);
      expect(warnings.filter((w) => w.includes('No API key'))).toEqual([]);
    });

    it('should not warn about skipped checks without a key, since --frozen never makes them', async () => {
      writeProject(references);
      makeClean();

      await (await syncCommand()).run({ frozen: true, dryRun: true });

      expect(requests).toEqual([]);
      expect(createClient).not.toHaveBeenCalled();
      expect(warnings.filter((w) => w.includes('No API key'))).toEqual([]);
    });

    it('should still warn for --dry-run alone without a key', async () => {
      writeProject(references);
      makeClean();

      await (await syncCommand()).run({ dryRun: true });

      expect(requests).toEqual([]);
      expect(warnings.filter((w) => w.includes('No API key'))).toHaveLength(1);
    });
  });

  it('should fail a translating run with the AuthError before any request', async () => {
    writeProject();

    const run = (await syncCommand()).run({});

    await expect(run).rejects.toBeInstanceOf(AuthError);
    await expect(run).rejects.toThrow('API key not set');
    expect(requests).toEqual([]);
    expect(fs.existsSync(path.join(tmpDir, '.deepl-sync.lock'))).toBe(false);
  });
});
