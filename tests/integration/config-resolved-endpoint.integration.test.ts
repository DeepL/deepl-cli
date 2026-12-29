/**
 * Integration tests for `config get --resolved-endpoint`: a real ConfigService
 * reading a config file, the command that reports the endpoint, and a client
 * built the way requests build it, so the report and the request target are
 * checked against each other.
 */

import * as fs from 'fs';
import * as path from 'path';
import nock from 'nock';
import { ConfigService } from '../../src/storage/config';
import { ConfigCommand } from '../../src/cli/commands/config';
import { DeepLClient } from '../../src/api/deepl-client';
import { resolveEndpoint } from '../../src/utils/resolve-endpoint';
import { createTestConfigDir } from '../helpers';

describe('config get --resolved-endpoint integration', () => {
  const testConfig = createTestConfigDir('int-resolved-endpoint');
  const configPath = path.join(testConfig.path, 'config.json');
  const originalEnvKey = process.env['DEEPL_API_KEY'];
  const clients: DeepLClient[] = [];
  let unmatched: string[];
  const onNoMatch = (req: Request) => {
    const url = new URL(req.url);
    unmatched.push(`${url.hostname}${url.pathname}${url.search}`);
  };

  beforeEach(() => {
    unmatched = [];
    nock.emitter.on('no match', onNoMatch);
    delete process.env['DEEPL_API_KEY'];
  });

  afterEach(() => {
    nock.emitter.removeListener('no match', onNoMatch);
    nock.abortPendingRequests();
    clients.forEach((c) => c.destroy());
    clients.length = 0;
    nock.cleanAll();
    if (fs.existsSync(configPath)) fs.unlinkSync(configPath);
    if (originalEnvKey === undefined) delete process.env['DEEPL_API_KEY'];
    else process.env['DEEPL_API_KEY'] = originalEnvKey;
  });

  afterAll(() => {
    testConfig.cleanup();
  });

  function loadConfig(contents: Record<string, unknown>): ConfigService {
    fs.writeFileSync(configPath, JSON.stringify(contents, null, 2));
    return new ConfigService(configPath);
  }

  /** The client createDeepLClient would build from this config. */
  function requestClient(config: ConfigService, override?: string) {
    const key =
      config.getValue<string>('auth.apiKey') ?? process.env['DEEPL_API_KEY']!;
    const client = new DeepLClient(key, {
      baseUrl: resolveEndpoint({
        apiKey: key,
        configBaseUrl: config.getValue<string>('api.baseUrl'),
        usePro: config.getValue<boolean>('api.usePro'),
        apiUrlOverride: override,
      }),
      maxRetries: 0,
    });
    clients.push(client);
    return client;
  }

  it.each<
    [string, Record<string, unknown>, string | undefined, string, string]
  >([
    [
      'a :fx key in the config',
      {
        auth: { apiKey: 'cfg-key:fx' },
        api: { baseUrl: 'https://api.deepl.com', usePro: true },
      },
      undefined,
      'https://api-free.deepl.com',
      'key-suffix',
    ],
    [
      'a non-standard api.baseUrl',
      {
        auth: { apiKey: 'cfg-key:fx' },
        api: { baseUrl: 'https://api-jp.deepl.com' },
      },
      undefined,
      'https://api-jp.deepl.com',
      'config',
    ],
    [
      'api.usePro: false with a pro key',
      {
        auth: { apiKey: 'cfg-key' },
        api: { baseUrl: 'https://api.deepl.com/v2', usePro: false },
      },
      undefined,
      'https://api-free.deepl.com',
      'use-pro',
    ],
    [
      'the defaults with a pro key',
      { auth: { apiKey: 'cfg-key' } },
      undefined,
      'https://api.deepl.com',
      'default',
    ],
    [
      'an --api-url override',
      {
        auth: { apiKey: 'cfg-key:fx' },
        api: { baseUrl: 'https://api-jp.deepl.com' },
      },
      'https://proxy.example.com',
      'https://proxy.example.com',
      'flag',
    ],
  ])(
    'reports the URL a request then reaches: %s',
    async (_label, contents, override, url, source) => {
      const config = loadConfig(contents);

      const resolved = new ConfigCommand(config).resolvedEndpoint(override);
      expect(resolved).toEqual({ url, source });
      expect(unmatched).toEqual([]);

      const scope = nock(resolved.url)
        .get('/v2/usage')
        .reply(200, { character_count: 1, character_limit: 500000 });
      await requestClient(config, override).getUsage();
      expect(scope.isDone()).toBe(true);
    }
  );

  it('uses DEEPL_API_KEY when the config holds no key, as requests do', () => {
    const config = loadConfig({});
    process.env['DEEPL_API_KEY'] = 'env-key:fx';

    expect(new ConfigCommand(config).resolvedEndpoint()).toEqual({
      url: 'https://api-free.deepl.com',
      source: 'key-suffix',
    });
  });

  it('resolves with no key anywhere, from config and defaults alone', () => {
    const config = loadConfig({ api: { usePro: false } });

    expect(new ConfigCommand(config).resolvedEndpoint()).toEqual({
      url: 'https://api-free.deepl.com',
      source: 'use-pro',
    });
    expect(unmatched).toEqual([]);
  });

  it('names the config file that set a non-standard baseUrl in text form', () => {
    const config = loadConfig({ api: { baseUrl: 'https://api-jp.deepl.com' } });
    const command = new ConfigCommand(config);

    expect(command.formatResolvedEndpoint(command.resolvedEndpoint())).toBe(
      `https://api-jp.deepl.com (config: set by api.baseUrl in ${configPath})`
    );
  });

  it('rejects an insecure --api-url exactly as a request would', () => {
    const config = loadConfig({});

    expect(() =>
      new ConfigCommand(config).resolvedEndpoint('http://evil.example.com')
    ).toThrow(/Insecure HTTP URL rejected/);
  });

  it('never includes the key in either output form', () => {
    const secret = 'integration-secret-key-0042:fx';
    const config = loadConfig({ auth: { apiKey: secret } });
    const command = new ConfigCommand(config);
    const resolved = command.resolvedEndpoint();

    expect(JSON.stringify(resolved)).not.toContain(secret);
    expect(command.formatResolvedEndpoint(resolved)).not.toContain(secret);
  });
});
