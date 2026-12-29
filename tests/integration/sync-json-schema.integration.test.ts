/**
 * Integration tests for a top-level `$schema` in a JSON message file, as
 * inlang/Paraglide writes it. It is never translated, is written to every
 * target byte-identical to the source, and a target or lockfile that already
 * holds a translated value is restored by the next sync.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

jest.unmock('fast-glob');

import nock from 'nock';
import { withRequestBody } from '../helpers/nock-setup';

import { loadSyncConfig } from '../../src/sync/sync-config';
import { computeSyncStatus } from '../../src/sync/sync-status';
import { computeSourceHash } from '../../src/sync/sync-lock';
import { createTmsClient } from '../../src/sync/tms-client';
import { pushTranslations } from '../../src/sync/sync-tms';
import {
  createSyncHarness,
  seedLockFile,
  writeSyncConfig,
} from '../helpers/sync-harness';
import { DEEPL_FREE_API_URL } from '../helpers/nock-setup';
import {
  TMS_BASE,
  TMS_PROJECT,
  tmsConfig,
  approvedTmsTrust,
} from '../helpers/tms-nock';

const SCHEMA = 'https://inlang.com/schema/inlang-message-format';
const SOURCE = `{
  "$schema": "${SCHEMA}",
  "hello": "Hallo Welt",
  "nav": {
    "home": "Startseite"
  }
}
`;

function replyCapturing(sent: string[]): nock.Scope {
  return nock(DEEPL_FREE_API_URL)
    .persist()
    .post('/v2/translate')
    .reply(
      200,
      withRequestBody((_uri, body) => {
        const texts = new URLSearchParams(body as string).getAll('text');
        sent.push(...texts);
        return {
          translations: texts.map((t) => ({
            text: `EN(${t})`,
            detected_source_language: 'DE',
            billed_characters: t.length,
          })),
        };
      })
    );
}

describe('sync of a JSON file with a top-level $schema', () => {
  let tmpDir: string;
  let harness: ReturnType<typeof createSyncHarness>;
  let envSnapshot: NodeJS.ProcessEnv;

  const targetPath = () => path.join(tmpDir, 'messages', 'en.json');
  const lockPath = () => path.join(tmpDir, '.deepl-sync.lock');

  beforeEach(() => {
    envSnapshot = { ...process.env };
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepl-json-schema-'));
    harness = createSyncHarness({ parsers: ['json'] });
    writeSyncConfig(tmpDir, {
      sourceLocale: 'de',
      targetLocales: ['en'],
      buckets: { json: { include: ['messages/de.json'] } },
    });
    fs.mkdirSync(path.join(tmpDir, 'messages'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'messages', 'de.json'), SOURCE);
  });

  afterEach(() => {
    harness.cleanup();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    nock.cleanAll();
    process.env = envSnapshot;
  });

  it('should write $schema byte-identical to the source and never send it', async () => {
    const sent: string[] = [];
    replyCapturing(sent);

    const result = await harness.syncService.sync(await loadSyncConfig(tmpDir));

    expect(result.success).toBe(true);
    expect(sent.sort()).toEqual(['Hallo Welt', 'Startseite']);
    const target = fs.readFileSync(targetPath(), 'utf-8');
    expect(target).toContain(`  "$schema": "${SCHEMA}",\n`);
    expect(JSON.parse(target)).toEqual({
      $schema: SCHEMA,
      hello: 'EN(Hallo Welt)',
      nav: { home: 'EN(Startseite)' },
    });
  });

  it('should report $schema skipped and unbilled on --dry-run', async () => {
    const result = await harness.syncService.sync(
      await loadSyncConfig(tmpDir, { dryRun: true }),
      { dryRun: true }
    );

    expect(result.skippedKeys).toBe(1);
    expect(result.skippedByReason).toEqual({ json_schema: 1 });
    expect(result.estimatedCharacters).toBe(
      'Hallo Welt'.length + 'Startseite'.length
    );
  });

  it('should count $schema as skipped in sync status', async () => {
    const status = await computeSyncStatus(
      await loadSyncConfig(tmpDir),
      harness.registry
    );

    expect(status.totalKeys).toBe(3);
    expect(status.skippedByReason).toEqual({ json_schema: 1 });
  });

  it('should skip $schema whatever its value', async () => {
    fs.writeFileSync(
      path.join(tmpDir, 'messages', 'de.json'),
      '{\n  "$schema": "../schema.json",\n  "hello": "Hallo"\n}\n'
    );
    const sent: string[] = [];
    replyCapturing(sent);

    await harness.syncService.sync(await loadSyncConfig(tmpDir));

    expect(sent).toEqual(['Hallo']);
    expect(JSON.parse(fs.readFileSync(targetPath(), 'utf-8'))).toEqual({
      $schema: '../schema.json',
      hello: 'EN(Hallo)',
    });
  });

  it('should not push $schema to a TMS', async () => {
    process.env['TMS_API_KEY'] = 'env-key';
    delete process.env['TMS_TOKEN'];
    writeSyncConfig(tmpDir, {
      sourceLocale: 'de',
      targetLocales: ['en'],
      tms: tmsConfig(),
      buckets: { json: { include: ['messages/de.json'] } },
    });
    fs.writeFileSync(
      targetPath(),
      JSON.stringify({ $schema: SCHEMA, hello: 'Hello world' }, null, 2)
    );
    const config = await loadSyncConfig(tmpDir);
    const client = await createTmsClient(config.tms!, approvedTmsTrust);
    const pushed: string[] = [];
    nock(TMS_BASE)
      .persist()
      .put(new RegExp(`/api/projects/${TMS_PROJECT}/keys/.+`))
      .reply(
        200,
        withRequestBody((uri: string) => {
          pushed.push(decodeURIComponent(uri.split('/keys/')[1]!));
          return {};
        })
      );

    const result = await pushTranslations(config, client, harness.registry);

    expect(pushed).toEqual(['hello']);
    expect(result.skipped).toContainEqual({
      file: 'messages/de.json',
      locale: 'en',
      reason: 'json_schema',
      key: '$schema',
    });
  });

  describe('a project synced before $schema was skipped', () => {
    const translated = 'https://inlang.com/schema/inlang-nachrichtenformat';

    function lockEntry(value: string) {
      const hash = computeSourceHash(value, undefined);
      return {
        source_hash: hash,
        source_text: value,
        translations: {
          en: {
            hash,
            translated_at: new Date(0).toISOString(),
            status: 'translated' as const,
          },
        },
      };
    }

    beforeEach(() => {
      fs.writeFileSync(
        targetPath(),
        JSON.stringify(
          {
            $schema: translated,
            hello: 'Hello world',
            nav: { home: 'Home' },
          },
          null,
          2
        ) + '\n'
      );
      seedLockFile(tmpDir, {
        sourceLocale: 'de',
        entries: {
          'messages/de.json': {
            $schema: lockEntry(SCHEMA),
            hello: lockEntry('Hallo Welt'),
            'nav.home': lockEntry('Startseite'),
          },
        },
      });
    });

    it('should report the stale lockfile entry as drift under --frozen', async () => {
      const result = await harness.syncService.sync(
        await loadSyncConfig(tmpDir, { frozen: true }),
        { frozen: true }
      );

      expect(result.driftDetected).toBe(true);
      expect(result.deletedKeys).toBe(1);
    });

    it('should restore the source $schema and drop it from the lockfile on the next sync', async () => {
      const sent: string[] = [];
      replyCapturing(sent);

      const result = await harness.syncService.sync(
        await loadSyncConfig(tmpDir)
      );

      expect(result.success).toBe(true);
      expect(sent).toEqual([]);
      expect(result.totalCharactersBilled).toBe(0);
      expect(JSON.parse(fs.readFileSync(targetPath(), 'utf-8'))).toEqual({
        $schema: SCHEMA,
        hello: 'Hello world',
        nav: { home: 'Home' },
      });
      const lock = JSON.parse(fs.readFileSync(lockPath(), 'utf-8')) as {
        entries: Record<string, Record<string, unknown>>;
      };
      expect(Object.keys(lock.entries['messages/de.json']!).sort()).toEqual([
        'hello',
        'nav.home',
      ]);

      const frozen = await harness.syncService.sync(
        await loadSyncConfig(tmpDir, { frozen: true }),
        { frozen: true }
      );
      expect(frozen.driftDetected).toBe(false);
    });
  });
});
