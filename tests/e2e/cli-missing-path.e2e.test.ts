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
  const { runCLI, runCLIExpectError } = makeNodeRunCLI(testConfig.path, {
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

      const result = runCLIExpectError(`translate "${input}" --to es`);

      expect(result.status).toBe(6);
      expect(result.output).toContain(`File not found: ${input}`);
      expect(await translateCalls()).toBe(before);
    }
  );

  it('translate --dry-run rejects a missing path the same way', () => {
    const result = runCLIExpectError('translate report.pdf --to es --dry-run');

    expect(result.status).toBe(6);
    expect(result.output).toContain('File not found: report.pdf');
    expect(result.output).not.toContain('Would translate text');
  });

  it('write exits 6 for a missing path', () => {
    const result = runCLIExpectError('write notes.md');

    expect(result.status).toBe(6);
    expect(result.output).toContain('File not found: notes.md');
  });

  it('still translates text that contains a slash', async () => {
    const before = await translateCalls();

    const output = runCLI('translate "and/or" --to es');

    expect(output.trim()).not.toBe('');
    expect(await translateCalls()).toBe(before + 1);
  });

  it('still translates a file that exists', () => {
    const file = path.join(testFiles.path, 'present.txt');
    const out = path.join(testFiles.path, 'present.es.txt');
    fs.writeFileSync(file, 'Hello');

    runCLI(`translate "${file}" --to es --output "${out}"`);

    expect(fs.existsSync(out)).toBe(true);
  });
});
