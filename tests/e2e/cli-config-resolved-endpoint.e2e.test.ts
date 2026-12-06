/**
 * E2E tests for `deepl config get --resolved-endpoint`: output on stdout in
 * both formats, exit codes, the flag combinations it refuses, and that it
 * neither prints the key nor contacts the endpoint it reports.
 */

import * as fs from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as path from 'path';
import { createTestConfigDir, makeNodeRunCLI } from '../helpers';

describe('deepl config get --resolved-endpoint E2E', () => {
  const testConfig = createTestConfigDir('e2e-resolved-endpoint');
  const configFile = path.join(testConfig.path, 'config.json');
  const { runCLI, runCLIExpectError } = makeNodeRunCLI(testConfig.path, {
    excludeApiKey: true,
    noColor: true,
  });

  afterEach(() => {
    if (fs.existsSync(configFile)) fs.unlinkSync(configFile);
  });

  afterAll(() => {
    testConfig.cleanup();
  });

  function writeConfig(contents: Record<string, unknown>): void {
    fs.writeFileSync(configFile, JSON.stringify(contents, null, 2));
  }

  it('prints JSON by default with no key configured', () => {
    const stdout = runCLI('config get --resolved-endpoint');

    expect(JSON.parse(stdout)).toEqual({
      url: 'https://api.deepl.com',
      source: 'default',
    });
  });

  it('prints one line under --format text', () => {
    writeConfig({ api: { usePro: false } });

    const stdout = runCLI('config get --resolved-endpoint --format text');

    expect(stdout).toBe(
      'https://api-free.deepl.com (use-pro: api.usePro is false)\n'
    );
  });

  it('routes a :fx DEEPL_API_KEY without printing the key', () => {
    const secret = 'e2e-secret-key-7731:fx';
    const stdout = runCLI('config get --resolved-endpoint', {
      env: { DEEPL_API_KEY: secret },
    });
    const text = runCLI('config get --resolved-endpoint --format text', {
      env: { DEEPL_API_KEY: secret },
    });

    expect(JSON.parse(stdout)).toEqual({
      url: 'https://api-free.deepl.com',
      source: 'key-suffix',
    });
    expect(stdout).not.toContain(secret);
    expect(text).not.toContain(secret);
    expect(text).not.toContain('7731');
  });

  it('names the config file behind a non-standard api.baseUrl', () => {
    writeConfig({ api: { baseUrl: 'https://api-jp.deepl.com' } });

    const stdout = runCLI('config get --resolved-endpoint --format text');

    expect(stdout.trim()).toBe(
      `https://api-jp.deepl.com (config: set by api.baseUrl in ${configFile})`
    );
  });

  it('honours the global --config file', () => {
    const altConfig = path.join(testConfig.path, 'alt.json');
    fs.writeFileSync(
      altConfig,
      JSON.stringify({ api: { baseUrl: 'https://proxy.example.com' } })
    );
    try {
      const stdout = runCLI(
        `--config ${altConfig} config get --resolved-endpoint`
      );
      expect(JSON.parse(stdout)).toEqual({
        url: 'https://proxy.example.com',
        source: 'config',
      });
    } finally {
      fs.unlinkSync(altConfig);
    }
  });

  it('reports --api-url as the flag source and never contacts it', async () => {
    let connections = 0;
    const server = http.createServer((_req, res) => res.end('{}'));
    server.on('connection', () => connections++);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}`;

    try {
      const stdout = runCLI(`config get --resolved-endpoint --api-url ${url}`, {
        env: { DEEPL_API_KEY: 'e2e-key' },
        timeout: 15000,
      });
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(JSON.parse(stdout)).toEqual({ url, source: 'flag' });
      expect(connections).toBe(0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('pipes cleanly into another program', () => {
    const stdout = runCLI(
      `config get --resolved-endpoint | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).source))"`
    );

    expect(stdout.trim()).toBe('default');
  });

  it('exits 6 when combined with a key argument', () => {
    const result = runCLIExpectError(
      'config get api.baseUrl --resolved-endpoint --format text'
    );

    expect(result.status).toBe(6);
    expect(result.output).toMatch(/--resolved-endpoint takes no key/);
    expect(result.output).toContain('deepl config get api.baseUrl');
  });

  it('exits 6 for --api-url without --resolved-endpoint', () => {
    const result = runCLIExpectError(
      'config get --api-url https://proxy.example.com --format text'
    );

    expect(result.status).toBe(6);
    expect(result.output).toMatch(
      /--api-url only applies together with --resolved-endpoint/
    );
  });

  it('exits 6 with the JSON error envelope for an insecure --api-url', () => {
    const result = runCLIExpectError(
      'config get --resolved-endpoint --api-url http://evil.example.com'
    );

    expect(result.status).toBe(6);
    const envelope = JSON.parse(result.output) as {
      ok: boolean;
      error: { code: string; message: string };
    };
    expect(envelope.ok).toBe(false);
    expect(envelope.error.code).toBe('ValidationError');
    expect(envelope.error.message).toMatch(/Insecure HTTP URL rejected/);
  });
});
