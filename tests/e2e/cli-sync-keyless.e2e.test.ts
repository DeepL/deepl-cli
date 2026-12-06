/**
 * E2E tests for the `deepl sync` modes that need no API key: `--frozen`,
 * `--dry-run`, `status`, `validate` and `audit` run with DEEPL_API_KEY unset
 * and no stored key, and a translating run still exits 2.
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { createTestConfigDir, createTestDir } from '../helpers';
import { computeSourceHash } from '../../src/sync/sync-lock';

const CLI_PATH = path.join(process.cwd(), 'dist/cli/index.js');

describe('CLI sync without an API key', () => {
  const testConfig = createTestConfigDir('e2e-sync-keyless');
  const testFiles = createTestDir('e2e-sync-keyless-files');
  let projectRoot: string;

  function run(args: string[]): {
    status: number | null;
    stdout: string;
    stderr: string;
  } {
    const { CI: _ci, DEEPL_API_KEY: _key, ...rest } = process.env;
    const result = spawnSync('node', [CLI_PATH, ...args], {
      encoding: 'utf-8',
      cwd: projectRoot,
      env: { ...rest, DEEPL_CONFIG_DIR: testConfig.path, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60000,
    });
    return {
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    };
  }

  function writeConfig(extra: string[] = []): void {
    fs.writeFileSync(
      path.join(projectRoot, '.deepl-sync.yaml'),
      [
        'version: 1',
        'source_locale: en',
        'target_locales:',
        '  - de',
        'buckets:',
        '  json:',
        '    include:',
        '      - "locales/en.json"',
        ...extra,
        '',
      ].join('\n')
    );
  }

  function makeClean(): void {
    fs.writeFileSync(
      path.join(projectRoot, 'locales', 'de.json'),
      JSON.stringify({ hello: 'Hallo' }, null, 2) + '\n'
    );
    const hash = computeSourceHash('Hello', undefined);
    const now = new Date(0).toISOString();
    fs.writeFileSync(
      path.join(projectRoot, '.deepl-sync.lock'),
      JSON.stringify(
        {
          _comment: 'test',
          version: 1,
          generated_at: now,
          source_locale: 'en',
          entries: {
            'locales/en.json': {
              hello: {
                source_hash: hash,
                source_text: 'Hello',
                translations: {
                  de: { hash, translated_at: now, status: 'translated' },
                },
              },
            },
          },
          stats: { total_keys: 1, total_translations: 1, last_sync: now },
        },
        null,
        2
      ) + '\n'
    );
  }

  beforeEach(() => {
    projectRoot = fs.mkdtempSync(path.join(testFiles.path, 'project-'));
    fs.mkdirSync(path.join(projectRoot, 'locales'), { recursive: true });
    fs.writeFileSync(
      path.join(projectRoot, 'locales', 'en.json'),
      JSON.stringify({ hello: 'Hello' }, null, 2) + '\n'
    );
    writeConfig();
  });

  afterAll(() => {
    testConfig.cleanup();
    testFiles.cleanup();
  });

  it('should exit 0 for --frozen on a clean project', () => {
    makeClean();

    const result = run(['sync', '--frozen']);

    expect(result.stderr).not.toContain('API key');
    expect(result.status).toBe(0);
  });

  it('should exit 10 for --frozen on drift', () => {
    const result = run(['sync', '--frozen']);

    expect(result.status).toBe(10);
    expect(result.stdout + result.stderr).toContain('Sync drift detected');
  });

  it('should exit 10 for --ci on drift', () => {
    expect(run(['sync', '--ci']).status).toBe(10);
  });

  it('should write the --frozen result as JSON on stdout', () => {
    makeClean();

    const result = run(['sync', '--frozen', '--format', 'json']);

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true });
  });

  it('should preview with --dry-run and name the checks it skipped', () => {
    writeConfig(['translation:', '  glossary: "Product terms"']);

    const result = run(['sync', '--dry-run']);

    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).toContain(
      '[dry-run] No translations performed.'
    );
    expect(result.stderr).toContain(
      'No API key, so this preview skipped checking that translation.glossary "Product terms" exist'
    );
    expect(fs.existsSync(path.join(projectRoot, 'locales', 'de.json'))).toBe(
      false
    );
  });

  it.each([['status'], ['validate'], ['audit']])(
    'should exit 0 for sync %s',
    (subcommand) => {
      makeClean();

      expect(run(['sync', subcommand]).status).toBe(0);
    }
  );

  it('should exit 2 for a translating sync', () => {
    const result = run(['sync']);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('API key not set');
    expect(fs.existsSync(path.join(projectRoot, 'locales', 'de.json'))).toBe(
      false
    );
  });
});
