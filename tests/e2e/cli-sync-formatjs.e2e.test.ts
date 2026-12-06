/**
 * E2E tests for the `formatjs` sync bucket: `formatjs extract` output synced
 * through the CLI against the mock DeepL server, whose recorded translate
 * requests show what was sent as text and as context.
 */

import { spawn, spawnSync, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import nock from 'nock';
import { createTestConfigDir, createTestDir } from '../helpers';

const CLI_PATH = path.join(process.cwd(), 'dist/cli/index.js');

const SOURCE = {
  greeting: {
    defaultMessage: 'Hello',
    description: 'Greeting on the dashboard header',
  },
  farewell: {
    defaultMessage: 'Translate me',
  },
};

interface TranslateRequest {
  texts: string[];
  context: string | null;
}

describe('CLI sync with a formatjs bucket', () => {
  const testConfig = createTestConfigDir('e2e-sync-formatjs');
  const testFiles = createTestDir('e2e-sync-formatjs-files');
  let mockServer: ChildProcess;
  let baseUrl: string;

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

  function run(
    cwd: string,
    args: string[]
  ): { status: number | null; stdout: string; stderr: string } {
    const { CI: _ci, DEEPL_API_KEY: _key, ...rest } = process.env;
    const result = spawnSync('node', [CLI_PATH, ...args], {
      encoding: 'utf-8',
      cwd,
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

  async function translateRequests(): Promise<TranslateRequest[]> {
    const res = await fetch(`${baseUrl}/__inspect`);
    const state = (await res.json()) as {
      translateRequests: TranslateRequest[];
    };
    return state.translateRequests;
  }

  function makeProject(name: string, bucket: string): string {
    const root = path.join(testFiles.path, name);
    fs.mkdirSync(path.join(root, 'lang'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'lang', 'en.json'),
      JSON.stringify(SOURCE, null, 2) + '\n'
    );
    fs.writeFileSync(
      path.join(root, '.deepl-sync.yaml'),
      [
        'version: 1',
        'source_locale: en',
        'target_locales:',
        '  - es',
        'buckets:',
        `  ${bucket}:`,
        '    include:',
        '      - "lang/en.json"',
        '',
      ].join('\n')
    );
    return root;
  }

  // The test process talks to the mock server on loopback only.
  beforeAll(async () => {
    nock.enableNetConnect('127.0.0.1');
    const port = await startMockServer();
    baseUrl = `http://127.0.0.1:${port}`;
    fs.writeFileSync(
      path.join(testConfig.path, 'config.json'),
      JSON.stringify({
        auth: { apiKey: 'mock-api-key-for-testing:fx' },
        api: { baseUrl, usePro: false },
        cache: { enabled: false, maxSize: 1048576, ttl: 2592000 },
        output: { format: 'text', verbose: false, color: false },
      })
    );
  }, 30000);

  beforeEach(async () => {
    nock.enableNetConnect('127.0.0.1');
    await fetch(`${baseUrl}/__reset`, { method: 'POST' });
  });

  afterAll(() => {
    if (mockServer) mockServer.kill('SIGTERM');
    testConfig.cleanup();
    testFiles.cleanup();
  });

  it('translates defaultMessage only, sends the description as context, and keeps the shape', async () => {
    const root = makeProject('formatjs', 'formatjs');

    const result = run(root, ['sync', '--yes']);
    expect(result.status).toBe(0);

    const requests = await translateRequests();
    const texts = requests.flatMap((r) => r.texts);
    expect(texts.sort()).toEqual(['Hello', 'Translate me']);
    expect(requests.find((r) => r.texts.includes('Hello'))!.context).toBe(
      'Greeting on the dashboard header'
    );
    expect(
      requests.find((r) => r.texts.includes('Translate me'))!.context
    ).toBeNull();

    const target = JSON.parse(
      fs.readFileSync(path.join(root, 'lang', 'es.json'), 'utf-8')
    ) as unknown;
    expect(target).toEqual({
      greeting: {
        defaultMessage: 'Hola',
        description: 'Greeting on the dashboard header',
      },
      farewell: { defaultMessage: 'Traduceme' },
    });

    expect(run(root, ['sync', '--frozen']).status).toBe(0);
  }, 60000);

  it('reports formatjs keys by message id in sync status --format json', () => {
    const root = makeProject('formatjs-status', 'formatjs');
    expect(run(root, ['sync', '--yes']).status).toBe(0);

    const status = run(root, ['sync', 'status', '--format', 'json']);
    expect(status.status).toBe(0);
    const parsed = JSON.parse(status.stdout) as { totalKeys?: number };
    expect(parsed.totalKeys).toBe(2);
  }, 60000);

  it('hints at the formatjs format when a json bucket points at extraction output', () => {
    const root = makeProject('json-hint', 'json');

    const result = run(root, ['sync', '--dry-run']);

    expect(result.status).toBe(0);
    const hints = result.stderr
      .split('\n')
      .filter((line) => line.includes('"formatjs"'));
    expect(hints).toHaveLength(1);
    expect(hints[0]).toContain('Bucket "json"');
    expect(hints[0]).toContain('lang/en.json');
  }, 60000);

  it('rejects a formatjs bucket over plain JSON with an actionable message', () => {
    const root = makeProject('formatjs-plain', 'formatjs');
    fs.writeFileSync(
      path.join(root, 'lang', 'en.json'),
      JSON.stringify({ greeting: 'Hello' })
    );

    const result = run(root, ['sync', '--yes']);

    expect(result.status).toBe(6);
    expect(result.stderr).toContain('"greeting" has no string defaultMessage');
    expect(result.stderr).toMatch(/json format/);
  }, 60000);

  it('writes a formatjs bucket with non-interactive sync init', () => {
    const root = path.join(testFiles.path, 'init');
    fs.mkdirSync(path.join(root, 'lang'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'lang', 'en.json'),
      JSON.stringify(SOURCE, null, 2)
    );

    const result = run(root, [
      'sync',
      'init',
      '--source-locale',
      'en',
      '--target-locales',
      'es',
      '--file-format',
      'formatjs',
      '--path',
      'lang/en.json',
    ]);

    expect(result.status).toBe(0);
    const config = fs.readFileSync(
      path.join(root, '.deepl-sync.yaml'),
      'utf-8'
    );
    expect(config).toContain('formatjs:');
    expect(config).toContain('lang/en.json');
  }, 60000);
});
