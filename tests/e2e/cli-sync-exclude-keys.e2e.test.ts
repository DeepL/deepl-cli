/**
 * E2E tests for keys `deepl sync` never sends for translation: a bucket's
 * `exclude_keys` globs, and a top-level `$schema` in JSON.
 */

import { spawn, spawnSync, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { createTestConfigDir, createTestDir } from '../helpers';

const CLI_PATH = path.join(process.cwd(), 'dist/cli/index.js');

describe('CLI sync with exclude_keys', () => {
  const testConfig = createTestConfigDir('e2e-sync-exclude-keys');
  const testFiles = createTestDir('e2e-sync-exclude-keys-files');
  let mockServer: ChildProcess;
  let projectRoot: string;

  function startMockServer(): Promise<number> {
    return new Promise((resolve, reject) => {
      const child = spawn(
        'node',
        [path.join(__dirname, 'mock-deepl-server.cjs')],
        { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } }
      );
      mockServer = child;
      let output = '';
      child.stdout.on('data', (data: Buffer) => {
        output += data.toString();
        const match = /PORT=(\d+)/.exec(output);
        if (match) resolve(parseInt(match[1]!, 10));
      });
      child.on('error', reject);
      setTimeout(
        () => reject(new Error('Mock server did not start within 15s')),
        15000
      );
    });
  }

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

  function writeConfig(bucketExtra: string[]): void {
    fs.writeFileSync(
      path.join(projectRoot, '.deepl-sync.yaml'),
      [
        'version: 1',
        'source_locale: en',
        'target_locales:',
        '  - es',
        'buckets:',
        '  json:',
        '    include:',
        '      - "locales/en.json"',
        ...bucketExtra,
        '',
      ].join('\n')
    );
  }

  const targetPath = () => path.join(projectRoot, 'locales', 'es.json');

  beforeAll(async () => {
    const port = await startMockServer();
    fs.writeFileSync(
      path.join(testConfig.path, 'config.json'),
      JSON.stringify({
        auth: { apiKey: 'mock-api-key-for-testing:fx' },
        api: { baseUrl: `http://127.0.0.1:${port}`, usePro: false },
        defaults: {
          targetLangs: [],
          formality: 'default',
          preserveFormatting: true,
        },
        cache: { enabled: false, maxSize: 1048576, ttl: 2592000 },
        output: { format: 'text', verbose: false, color: false },
        watch: { debounceMs: 500, autoCommit: false, pattern: '*.md' },
      })
    );
  }, 30000);

  beforeEach(() => {
    projectRoot = fs.mkdtempSync(path.join(testFiles.path, 'project-'));
    fs.mkdirSync(path.join(projectRoot, 'locales'), { recursive: true });
    fs.writeFileSync(
      path.join(projectRoot, 'locales', 'en.json'),
      JSON.stringify(
        {
          brand: { name: 'Acme', tagline: 'Built to last' },
          greeting: 'Hello',
        },
        null,
        2
      ) + '\n'
    );
    writeConfig(['    exclude_keys:', '      - "brand.*"']);
  });

  afterAll(() => {
    if (mockServer) mockServer.kill('SIGTERM');
    testConfig.cleanup();
    testFiles.cleanup();
  });

  it('should copy excluded keys to the target unchanged and exit 0', () => {
    const result = run(['sync']);

    expect(result.status).toBe(0);
    expect(JSON.parse(fs.readFileSync(targetPath(), 'utf-8'))).toEqual({
      brand: { name: 'Acme', tagline: 'Built to last' },
      greeting: 'Hola',
    });
  });

  it('should leave nothing for --frozen to report after a sync', () => {
    expect(run(['sync']).status).toBe(0);

    expect(run(['sync', '--frozen']).status).toBe(0);
  });

  it('should say on --dry-run that the excluded keys are not billed', () => {
    const result = run(['sync', '--dry-run']);

    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).toContain(
      '2 keys are skipped (exclude_keys): not sent for translation and not billed.'
    );
    expect(fs.existsSync(targetPath())).toBe(false);
  });

  it('should report skippedKeys in --dry-run --format json on stdout', () => {
    const result = run(['sync', '--dry-run', '--format', 'json']);

    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(parsed['skippedKeys']).toBe(2);
    expect(parsed['estimatedCharacters']).toBe('Hello'.length);
  });

  it('should count the excluded keys in sync status', () => {
    const text = run(['sync', 'status']);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain(
      'Source: en (3 keys, 2 skipped (exclude_keys))'
    );

    const json = run(['sync', 'status', '--format', 'json']);
    const parsed = JSON.parse(json.stdout) as Record<string, unknown>;
    expect(parsed['skippedKeys']).toBe(2);
    expect(parsed['skippedByReason']).toEqual({ excluded_key: 2 });
  });

  describe('a Paraglide message file', () => {
    const schema = 'https://inlang.com/schema/inlang-message-format';

    beforeEach(() => {
      fs.rmSync(path.join(projectRoot, 'locales'), {
        recursive: true,
        force: true,
      });
      fs.mkdirSync(path.join(projectRoot, 'messages'), { recursive: true });
      fs.writeFileSync(
        path.join(projectRoot, 'messages', 'de.json'),
        `{\n  "$schema": "${schema}",\n  "hello": "Hello"\n}\n`
      );
      fs.writeFileSync(
        path.join(projectRoot, '.deepl-sync.yaml'),
        [
          'version: 1',
          'source_locale: de',
          'target_locales:',
          '  - en',
          'buckets:',
          '  json:',
          '    include:',
          '      - "messages/de.json"',
          '',
        ].join('\n')
      );
    });

    it('should report $schema skipped and not billed on --dry-run', () => {
      const result = run(['sync', '--dry-run']);

      expect(result.status).toBe(0);
      expect(result.stdout + result.stderr).toContain(
        '1 key is skipped ($schema): not sent for translation and not billed.'
      );
    });

    it('should write $schema byte-identical to the source', () => {
      expect(run(['sync']).status).toBe(0);

      const target = fs.readFileSync(
        path.join(projectRoot, 'messages', 'en.json'),
        'utf-8'
      );
      expect(target).toContain(`  "$schema": "${schema}",\n`);
      expect(JSON.parse(target)).toEqual({ $schema: schema, hello: 'Hola' });
    });
  });

  it('should suggest exclude_keys for a misspelled field and exit 7', () => {
    writeConfig(['    exclude_key:', '      - "brand.*"']);

    const result = run(['sync', '--dry-run']);

    expect(result.status).toBe(7);
    expect(result.stderr).toContain('Unknown field "exclude_key"');
    expect(result.stderr).toContain('Did you mean "exclude_keys"?');
  });
});
