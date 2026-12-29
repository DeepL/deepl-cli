/**
 * Integration tests for `buckets.<format>.exclude_keys`: keys matched by a
 * key-path glob are never sent for translation, are written to every target
 * with the source value, and are counted as skipped.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

jest.unmock('fast-glob');

import nock from 'nock';
import { withRequestBody } from '../helpers/nock-setup';

import { loadSyncConfig } from '../../src/sync/sync-config';
import { computeSyncStatus } from '../../src/sync/sync-status';
import { createTmsClient } from '../../src/sync/tms-client';
import { pullTranslations, pushTranslations } from '../../src/sync/sync-tms';
import { ConfigError } from '../../src/utils/errors';
import { createSyncHarness, writeSyncConfig } from '../helpers/sync-harness';
import { DEEPL_FREE_API_URL } from '../helpers/nock-setup';
import {
  TMS_BASE,
  TMS_PROJECT,
  tmsConfig,
  approvedTmsTrust,
} from '../helpers/tms-nock';

const SOURCE = {
  brand: { name: 'Acme', tagline: 'Built to last' },
  greeting: 'Hello',
};

function replyCapturing(sent: string[]): nock.Scope {
  return nock(DEEPL_FREE_API_URL)
    .persist()
    .post('/v2/translate')
    .reply(
      200,
      withRequestBody((_uri, body) => {
        const params = new URLSearchParams(body as string);
        const texts = params.getAll('text');
        sent.push(...texts);
        const lang = params.get('target_lang') ?? '';
        return {
          translations: texts.map((t) => ({
            text: `[${lang}] ${t}`,
            detected_source_language: 'EN',
            billed_characters: t.length,
          })),
        };
      })
    );
}

describe('sync with exclude_keys', () => {
  let tmpDir: string;
  let harness: ReturnType<typeof createSyncHarness>;
  let envSnapshot: NodeJS.ProcessEnv;

  const sourcePath = () => path.join(tmpDir, 'locales', 'en.json');
  const targetPath = (locale: string) =>
    path.join(tmpDir, 'locales', `${locale}.json`);
  const readTarget = (locale: string): Record<string, unknown> =>
    JSON.parse(fs.readFileSync(targetPath(locale), 'utf-8')) as Record<
      string,
      unknown
    >;

  function writeSource(data: unknown): void {
    fs.mkdirSync(path.dirname(sourcePath()), { recursive: true });
    fs.writeFileSync(sourcePath(), JSON.stringify(data, null, 2) + '\n');
  }

  beforeEach(() => {
    envSnapshot = { ...process.env };
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepl-exclude-keys-'));
    harness = createSyncHarness({ parsers: ['json'] });
    writeSyncConfig(tmpDir, {
      targetLocales: ['de', 'fr'],
      buckets: {
        json: { include: ['locales/en.json'], exclude_keys: ['brand.*'] },
      },
    });
    writeSource(SOURCE);
  });

  afterEach(() => {
    harness.cleanup();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    nock.cleanAll();
    process.env = envSnapshot;
  });

  it('should never send an excluded key for translation', async () => {
    const sent: string[] = [];
    replyCapturing(sent);

    const result = await harness.syncService.sync(await loadSyncConfig(tmpDir));

    expect(result.success).toBe(true);
    expect(sent.sort()).toEqual(['Hello', 'Hello']);
    expect(result.totalCharactersBilled).toBe('Hello'.length * 2);
  });

  it('should write excluded keys to every target with the source value', async () => {
    replyCapturing([]);

    await harness.syncService.sync(await loadSyncConfig(tmpDir));

    for (const locale of ['de', 'fr']) {
      expect(readTarget(locale)).toEqual({
        brand: { name: 'Acme', tagline: 'Built to last' },
        greeting: `[${locale.toUpperCase()}] Hello`,
      });
    }
  });

  it('should overwrite a translated value of an excluded key with the source', async () => {
    fs.writeFileSync(
      targetPath('de'),
      JSON.stringify({ brand: { name: 'Akme' }, greeting: 'Hallo' }, null, 2)
    );
    replyCapturing([]);

    await harness.syncService.sync(await loadSyncConfig(tmpDir));

    expect((readTarget('de')['brand'] as Record<string, unknown>)['name']).toBe(
      'Acme'
    );
  });

  it('should prune an excluded key the source no longer has', async () => {
    replyCapturing([]);
    await harness.syncService.sync(await loadSyncConfig(tmpDir));

    writeSource({ brand: { name: 'Acme' }, greeting: 'Hello', bye: 'Bye' });
    await harness.syncService.sync(await loadSyncConfig(tmpDir));

    for (const locale of ['de', 'fr']) {
      const target = readTarget(locale);
      expect(target['brand']).toEqual({ name: 'Acme' });
      expect(target['bye']).toBe(`[${locale.toUpperCase()}] Bye`);
    }
  });

  it('should write an excluded key added on its own to existing targets', async () => {
    const sent: string[] = [];
    replyCapturing(sent);
    writeSource({ greeting: 'Hello' });
    await harness.syncService.sync(await loadSyncConfig(tmpDir));
    sent.length = 0;

    writeSource(SOURCE);
    await harness.syncService.sync(await loadSyncConfig(tmpDir));

    expect(sent).toEqual([]);
    for (const locale of ['de', 'fr']) {
      expect(readTarget(locale)['brand']).toEqual({
        name: 'Acme',
        tagline: 'Built to last',
      });
    }
  });

  it('should restore a hand-edited excluded key when nothing else changed', async () => {
    replyCapturing([]);
    await harness.syncService.sync(await loadSyncConfig(tmpDir));
    const edited = readTarget('de');
    (edited['brand'] as Record<string, unknown>)['name'] = 'Akme';
    fs.writeFileSync(targetPath('de'), JSON.stringify(edited, null, 2));

    await harness.syncService.sync(await loadSyncConfig(tmpDir));

    expect((readTarget('de')['brand'] as Record<string, unknown>)['name']).toBe(
      'Acme'
    );
  });

  it('should not record excluded keys in the lockfile', async () => {
    replyCapturing([]);

    await harness.syncService.sync(await loadSyncConfig(tmpDir));

    const lock = JSON.parse(
      fs.readFileSync(path.join(tmpDir, '.deepl-sync.lock'), 'utf-8')
    ) as { entries: Record<string, Record<string, unknown>> };
    expect(Object.keys(lock.entries['locales/en.json']!)).toEqual(['greeting']);
  });

  it('should leave the project clean for --frozen after a sync', async () => {
    replyCapturing([]);
    await harness.syncService.sync(await loadSyncConfig(tmpDir));

    const frozen = await harness.syncService.sync(
      await loadSyncConfig(tmpDir, { frozen: true }),
      { frozen: true }
    );

    expect(frozen.driftDetected).toBe(false);
  });

  it('should report excluded keys as skipped and unbilled on --dry-run', async () => {
    const result = await harness.syncService.sync(
      await loadSyncConfig(tmpDir, { dryRun: true }),
      { dryRun: true }
    );

    expect(result.skippedKeys).toBe(2);
    expect(result.skippedByReason).toEqual({ excluded_key: 2 });
    expect(result.estimatedCharacters).toBe('Hello'.length * 2);
    expect(nock.pendingMocks()).toEqual([]);
  });

  it('should count excluded keys in sync status', async () => {
    const status = await computeSyncStatus(
      await loadSyncConfig(tmpDir),
      harness.registry
    );

    expect(status.totalKeys).toBe(3);
    expect(status.skippedKeys).toBe(2);
    expect(status.skippedByReason).toEqual({ excluded_key: 2 });
  });

  it('should reject an exclude_keys entry that is not a string at load', async () => {
    fs.writeFileSync(
      path.join(tmpDir, '.deepl-sync.yaml'),
      [
        'version: 1',
        'source_locale: en',
        'target_locales: [de]',
        'buckets:',
        '  json:',
        '    include: [locales/en.json]',
        '    exclude_keys: [1]',
        '',
      ].join('\n')
    );

    await expect(loadSyncConfig(tmpDir)).rejects.toThrow(ConfigError);
  });

  describe('TMS push and pull', () => {
    beforeEach(() => {
      process.env['TMS_API_KEY'] = 'env-key';
      delete process.env['TMS_TOKEN'];
      writeSyncConfig(tmpDir, {
        targetLocales: ['de'],
        tms: tmsConfig(),
        buckets: {
          json: { include: ['locales/en.json'], exclude_keys: ['brand.*'] },
        },
      });
      fs.writeFileSync(
        targetPath('de'),
        JSON.stringify(
          {
            brand: { name: 'Acme', tagline: 'Built to last' },
            greeting: 'Hallo',
          },
          null,
          2
        )
      );
    });

    it('should not push excluded keys and report them as excluded', async () => {
      const config = await loadSyncConfig(tmpDir);
      const client = await createTmsClient(config.tms!, approvedTmsTrust);
      const pushedKeys: string[] = [];
      nock(TMS_BASE)
        .persist()
        .put(new RegExp(`/api/projects/${TMS_PROJECT}/keys/.+`))
        .reply(
          200,
          withRequestBody((uri: string) => {
            pushedKeys.push(decodeURIComponent(uri.split('/keys/')[1]!));
            return {};
          })
        );

      const result = await pushTranslations(config, client, harness.registry);

      expect(pushedKeys).toEqual(['greeting']);
      expect(
        result.skipped
          .filter((s) => s.reason === 'excluded_key')
          .map((s) => s.key)
      ).toEqual(['brand.name', 'brand.tagline']);
    });

    it('should keep excluded keys with the source value on pull', async () => {
      const config = await loadSyncConfig(tmpDir);
      const client = await createTmsClient(config.tms!, approvedTmsTrust);
      nock(TMS_BASE)
        .get(`/api/projects/${TMS_PROJECT}/keys/export`)
        .query(true)
        .reply(200, { greeting: 'Servus', 'brand.name': 'Akme' });

      await pullTranslations(config, client, harness.registry);

      expect(readTarget('de')).toEqual({
        brand: { name: 'Acme', tagline: 'Built to last' },
        greeting: 'Servus',
      });
    });
  });
});
