/**
 * Unit tests for the client `deepl sync` gets when a run may need no API:
 * `--frozen` and `--dry-run` must work with no API key, so the real client is
 * only created once a method is actually called.
 */

import {
  apiKeyConfigured,
  createSyncCommand,
  deferredDeepLClient,
  type ServiceDeps,
} from '../../../src/cli/commands/service-factory';
import { DeepLClient } from '../../../src/api/deepl-client';
import { AuthError } from '../../../src/utils/errors';
import type { ConfigService } from '../../../src/storage/config';
import type { SyncCommand } from '../../../src/cli/commands/sync-command';

function fakeConfig(apiKey: string | undefined): ConfigService {
  return {
    getValue: jest.fn((key: string) =>
      key === 'auth.apiKey' ? apiKey : undefined
    ),
  } as unknown as ConfigService;
}

describe('deferredDeepLClient', () => {
  it('should not create the client until a method is called', async () => {
    const real = new DeepLClient('test-key:fx');
    jest.spyOn(real, 'listGlossaries').mockResolvedValue([]);
    const create = jest.fn(() => Promise.resolve(real));

    const client = await deferredDeepLClient(create);
    expect(create).not.toHaveBeenCalled();

    await expect(client.listGlossaries()).resolves.toEqual([]);
    await client.listGlossaries();
    expect(create).toHaveBeenCalledTimes(1);
    expect(real.listGlossaries).toHaveBeenCalledTimes(2);
  });

  it('should pass the creation failure through to the caller', async () => {
    const create = jest.fn(() =>
      Promise.reject(new AuthError('API key not set'))
    );
    const client = await deferredDeepLClient(create);

    await expect(client.listGlossaries()).rejects.toThrow('API key not set');
  });

  it('should refuse a non-method property before the client exists', async () => {
    const client = await deferredDeepLClient(() =>
      Promise.resolve(new DeepLClient('test-key:fx'))
    );

    expect(() => client.resolvedBaseUrl).toThrow(AuthError);
  });

  it('should forward a non-method property once the client exists', async () => {
    const real = new DeepLClient('test-key:fx');
    jest.spyOn(real, 'listGlossaries').mockResolvedValue([]);
    const client = await deferredDeepLClient(() => Promise.resolve(real));

    await client.listGlossaries();

    expect(client.resolvedBaseUrl).toBe(real.resolvedBaseUrl);
  });

  it('should answer Object.prototype members without creating the client', async () => {
    const create = jest.fn(() =>
      Promise.resolve(new DeepLClient('test-key:fx'))
    );
    const client = await deferredDeepLClient(create);

    expect(String(client)).toBe('[object Object]');
    expect(client).toBeInstanceOf(DeepLClient);
    expect(create).not.toHaveBeenCalled();
  });

  it('should not look like a promise', async () => {
    const client = await deferredDeepLClient(() =>
      Promise.resolve(new DeepLClient('test-key:fx'))
    );

    expect((client as unknown as { then?: unknown }).then).toBeUndefined();
  });
});

describe('apiKeyConfigured', () => {
  const saved = process.env['DEEPL_API_KEY'];
  afterEach(() => {
    if (saved === undefined) delete process.env['DEEPL_API_KEY'];
    else process.env['DEEPL_API_KEY'] = saved;
  });

  it('should be true for a stored key', () => {
    delete process.env['DEEPL_API_KEY'];
    expect(apiKeyConfigured(fakeConfig('stored:fx'))).toBe(true);
  });

  it('should be true for DEEPL_API_KEY when nothing is stored', () => {
    process.env['DEEPL_API_KEY'] = 'env:fx';
    expect(apiKeyConfigured(fakeConfig(undefined))).toBe(true);
  });

  it('should be false with neither', () => {
    delete process.env['DEEPL_API_KEY'];
    expect(apiKeyConfigured(fakeConfig(undefined))).toBe(false);
  });
});

describe('createSyncCommand', () => {
  function clientOf(command: SyncCommand): DeepLClient {
    return (
      command as unknown as {
        syncService: { glossaryService: { client: DeepLClient } };
      }
    ).syncService.glossaryService.client;
  }

  function deps(apiKey: string | undefined): {
    deps: Pick<
      ServiceDeps,
      'createDeepLClient' | 'getConfigService' | 'getCacheService'
    >;
    create: jest.Mock;
  } {
    const create = jest.fn(() =>
      Promise.resolve(new DeepLClient('test-key:fx'))
    );
    return {
      create,
      deps: {
        createDeepLClient: create,
        getConfigService: () => fakeConfig(apiKey),
        getCacheService: () => Promise.resolve(undefined),
      },
    };
  }

  const saved = process.env['DEEPL_API_KEY'];
  beforeEach(() => delete process.env['DEEPL_API_KEY']);
  afterEach(() => {
    if (saved !== undefined) process.env['DEEPL_API_KEY'] = saved;
  });

  it('should create the client up front by default', async () => {
    const { deps: d, create } = deps('k:fx');
    await createSyncCommand(d);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('should not create a client when deferred', async () => {
    const { deps: d, create } = deps(undefined);
    await createSyncCommand(d, { deferClient: true });
    expect(create).not.toHaveBeenCalled();
  });

  it('should throw AuthError from an API call of a deferred keyless client, without createDeepLClient', async () => {
    const { deps: d, create } = deps(undefined);
    const command = await createSyncCommand(d, { deferClient: true });
    const client = clientOf(command);

    await expect(client.listGlossaries()).rejects.toBeInstanceOf(AuthError);
    expect(create).not.toHaveBeenCalled();
  });

  it('should create the client up front when deferred but a key is configured', async () => {
    const { deps: d, create } = deps('k:fx');
    const command = await createSyncCommand(d, { deferClient: true });
    const client = clientOf(command);

    expect(create).toHaveBeenCalledTimes(1);
    expect(client.resolvedBaseUrl).toBe('https://api-free.deepl.com');
  });
});
