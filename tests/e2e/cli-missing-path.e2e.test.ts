/**
 * E2E tests for a command argument that reads as a file path but names no
 * existing file: it fails locally with exit 6 instead of being sent to the API
 * as text. The mock accepts every request, so a request that got through would
 * succeed; its translate counter shows none did.
 */

import * as fs from 'fs';
import nock from 'nock';
import * as path from 'path';
import {
  CLI_TEST_TIMEOUT_MS,
  createTestConfigDir,
  createTestDir,
  makeNodeRunCLI,
  startMockDeepLServer,
  writeBaseUrlConfig,
  type MockDeepLServer,
} from '../helpers';

describe('Missing file path E2E', () => {
  const testConfig = createTestConfigDir('e2e-missing-path');
  const testFiles = createTestDir('missing-path');
  const { runCLIAsync } = makeNodeRunCLI(testConfig.path, {
    apiKey: 'test-key:fx',
    noColor: true,
  });
  let server: MockDeepLServer;

  const translateCalls = async (): Promise<number> => {
    const res = await fetch(`${server.baseUrl}/__inspect`);
    return ((await res.json()) as { translateCalls: number }).translateCalls;
  };

  beforeAll(async () => {
    server = await startMockDeepLServer();
    writeBaseUrlConfig(testConfig.path, server.baseUrl);
  });

  // setup.ts disables net connect for the test process; the counter is read
  // from here, over loopback.
  beforeEach(() => {
    nock.enableNetConnect('127.0.0.1');
  });

  afterAll(() => {
    server?.stop();
    testConfig.cleanup();
    testFiles.cleanup();
  });

  it.each([
    'nonexistent.txt',
    'report.pdf',
    '/nonexistent/file.pdf',
    './drafts/letter.docx',
  ])(
    'translate %s exits 6 with file not found and sends nothing',
    async (input) => {
      const before = await translateCalls();

      const result = await runCLIAsync(`translate "${input}" --to es`);

      expect(result.status).toBe(6);
      expect(result.output).toContain(`File not found: ${input}`);
      expect(await translateCalls()).toBe(before);
    },
    CLI_TEST_TIMEOUT_MS
  );

  it(
    'translate --dry-run rejects a missing path the same way',
    async () => {
      const result = await runCLIAsync(
        'translate report.pdf --to es --dry-run'
      );

      expect(result.status).toBe(6);
      expect(result.output).toContain('File not found: report.pdf');
      expect(result.output).not.toContain('Would translate text');
    },
    CLI_TEST_TIMEOUT_MS
  );

  it(
    'write exits 6 for a missing path',
    async () => {
      const result = await runCLIAsync('write notes.md');

      expect(result.status).toBe(6);
      expect(result.output).toContain('File not found: notes.md');
    },
    CLI_TEST_TIMEOUT_MS
  );

  it(
    'still translates text that contains a slash',
    async () => {
      const before = await translateCalls();

      const result = await runCLIAsync('translate "and/or" --to es');

      expect(result.status).toBe(0);
      expect(result.stdout.trim()).not.toBe('');
      expect(await translateCalls()).toBe(before + 1);
    },
    CLI_TEST_TIMEOUT_MS
  );

  it(
    'still translates a file that exists',
    async () => {
      const file = path.join(testFiles.path, 'present.txt');
      const out = path.join(testFiles.path, 'present.es.txt');
      fs.writeFileSync(file, 'Hello');

      const result = await runCLIAsync(
        `translate "${file}" --to es --output "${out}"`
      );

      expect(result.status).toBe(0);
      expect(fs.existsSync(out)).toBe(true);
    },
    CLI_TEST_TIMEOUT_MS
  );
});
