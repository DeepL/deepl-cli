/**
 * E2E tests for how a 403 from the API is reported.
 *
 * The local server answers the way the DeepL API does: "Wrong endpoint" for a
 * key sent to the other plan's host, and "Forbidden." for a bad key. It
 * listens in this process, so the CLI is spawned asynchronously.
 */

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { assertErrorEnvelope } from '../helpers/assert-error-envelope';

const CLI_PATH = path.join(process.cwd(), 'dist/cli/index.js');
const DOCS =
  ' You can find more info in our docs: https://developers.deepl.com/docs/getting-started/auth';
const WRONG_HOST_KEY = 'other-plans-key:fx';
const BAD_KEY = 'bad-key:fx';
const DENIED_KEY = 'denied-key:fx';

interface CLIResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

describe('403 reporting E2E', () => {
  let server: http.Server;
  let baseUrl: string;
  let configDir: string;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const key = (req.headers['authorization'] ?? '').replace(
        /^DeepL-Auth-Key\s+/i,
        ''
      );
      req.resume();
      req.on('end', () => {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            message:
              key === WRONG_HOST_KEY
                ? `Wrong endpoint. Use https://api.deepl.com.${DOCS}`
                : key === DENIED_KEY
                  ? 'This feature is not available on your plan.'
                  : `Forbidden.${DOCS}`,
          })
        );
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepl-403-'));
    fs.writeFileSync(
      path.join(configDir, 'config.json'),
      JSON.stringify({ api: { baseUrl } }),
      { mode: 0o600 }
    );
  });

  afterEach(() => {
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  function run(
    args: string[],
    apiKey: string | undefined,
    stdin?: string,
    cwd?: string
  ): Promise<CLIResult> {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DEEPL_CONFIG_DIR: configDir,
      NO_COLOR: '1',
    };
    delete env['DEEPL_API_KEY'];
    if (apiKey !== undefined) env['DEEPL_API_KEY'] = apiKey;
    return new Promise((resolve) => {
      const child = spawn('node', [CLI_PATH, ...args], { env, cwd });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
      child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
      child.on('close', (status) => resolve({ status, stdout, stderr }));
      child.stdin.end(stdin ?? '');
    });
  }

  it('reports a wrong endpoint in the JSON envelope with its own code and exit 2', async () => {
    const result = await run(
      ['translate', 'Hello', '--to', 'de', '--format', 'json'],
      WRONG_HOST_KEY
    );

    expect(result.status).toBe(2);
    const envelope = assertErrorEnvelope(result.stdout, 'WrongEndpoint', 2);
    expect(envelope.error.message).toContain(baseUrl);
    expect(envelope.error.message).not.toMatch(/invalid api key/i);
    expect(envelope.error.suggestion).toContain('https://api.deepl.com');
    expect(envelope.error.suggestion).toContain(
      'deepl config get --resolved-endpoint'
    );
  });

  it('says wrong endpoint, not invalid key, in text mode', async () => {
    const result = await run(
      ['translate', 'Hello', '--to', 'de'],
      WRONG_HOST_KEY
    );

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Wrong endpoint');
    expect(result.stderr).not.toMatch(/invalid api key/i);
  });

  it('still reports a bad key as an invalid API key', async () => {
    const result = await run(
      ['translate', 'Hello', '--to', 'de', '--format', 'json'],
      BAD_KEY
    );

    expect(result.status).toBe(2);
    const envelope = assertErrorEnvelope(result.stdout, 'AuthError', 2);
    expect(envelope.error.message).toContain('Invalid API key');
  });

  it('refuses to store a key that auth set-key finds on the wrong endpoint, and says why', async () => {
    const result = await run(
      ['auth', 'set-key', '--from-stdin'],
      undefined,
      `${WRONG_HOST_KEY}\n`
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Wrong endpoint');
    expect(result.stderr).not.toMatch(/invalid api key/i);
    const saved = JSON.parse(
      fs.readFileSync(path.join(configDir, 'config.json'), 'utf-8')
    ) as { auth?: { apiKey?: string } };
    expect(saved.auth?.apiKey).toBeUndefined();
  });

  describe('deepl sync', () => {
    let projectRoot: string;

    beforeEach(() => {
      projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deepl-403-sync-'));
      fs.mkdirSync(path.join(projectRoot, 'locales', 'en'), {
        recursive: true,
      });
      for (const name of ['app', 'errors']) {
        fs.writeFileSync(
          path.join(projectRoot, 'locales', 'en', `${name}.json`),
          JSON.stringify({ hello: 'Hello', bye: 'Goodbye' }, null, 2) + '\n'
        );
      }
      fs.writeFileSync(
        path.join(projectRoot, '.deepl-sync.yaml'),
        [
          'version: 1',
          'source_locale: en',
          'target_locales:',
          '  - de',
          '  - fr',
          'buckets:',
          '  json:',
          '    include:',
          '      - "locales/en/*.json"',
          '',
        ].join('\n')
      );
    });

    afterEach(() => {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    });

    it.each([
      ['a wrong endpoint', WRONG_HOST_KEY, 'Wrong endpoint'],
      ['an access-denied answer', DENIED_KEY, 'Access denied'],
    ])(
      'aborts once with exit 2 on %s instead of failing every file and locale',
      async (_label, apiKey, message) => {
        const result = await run(['sync'], apiKey, undefined, projectRoot);

        expect(result.status).toBe(2);
        expect(result.stderr).toContain(message);
        const errorLines = result.stderr
          .split('\n')
          .filter((line) => line.startsWith('Error: '));
        expect(errorLines).toHaveLength(1);
        expect(errorLines[0]).toContain(message);
        expect(result.stderr).not.toContain('Sync failed for locale');
        expect(
          fs.existsSync(path.join(projectRoot, 'locales', 'de', 'app.json'))
        ).toBe(false);
      }
    );
  });
});
