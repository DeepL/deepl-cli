/**
 * Tests for Config Command
 */

import { ConfigCommand } from '../../src/cli/commands/config';
import { ConfigService } from '../../src/storage/config';
import { createMockConfigService } from '../helpers/mock-factories';

// Mock dependencies
jest.mock('../../src/storage/config');

describe('ConfigCommand', () => {
  let mockConfigService: jest.Mocked<ConfigService>;
  let configCommand: ConfigCommand;

  beforeEach(() => {
    jest.clearAllMocks();

    mockConfigService = createMockConfigService();

    configCommand = new ConfigCommand(mockConfigService);
  });

  describe('get()', () => {
    it('should get specific config value', async () => {
      (mockConfigService.getValue as jest.Mock).mockReturnValueOnce('es');

      const value = await configCommand.get('defaults.sourceLang');

      expect(value).toBe('es');
      expect(mockConfigService.getValue).toHaveBeenCalledWith(
        'defaults.sourceLang'
      );
    });

    it('should return undefined for non-existent key', async () => {
      const value = await configCommand.get('nonexistent.key');

      expect(value).toBeUndefined();
    });

    it('should get entire config when no key specified', async () => {
      (mockConfigService.get as jest.Mock).mockReturnValueOnce({
        auth: { apiKey: 'test-key' },
        api: { baseUrl: 'https://api.deepl.com/v2', usePro: true },
        defaults: {
          sourceLang: undefined,
          targetLangs: ['es', 'fr'],
          formality: 'default',
          preserveFormatting: true,
        },
        cache: { enabled: true, maxSize: 1024, ttl: 2592000 },
        output: { format: 'text', color: true, verbose: false },
        watch: { debounceMs: 500, autoCommit: false, pattern: '**/*' },
      });

      const config = await configCommand.get();

      expect(config).toBeDefined();
      expect(config).toHaveProperty('auth');
      expect(config).toHaveProperty('defaults');
    });

    it('should mask API key when returning entire config', async () => {
      (mockConfigService.get as jest.Mock).mockReturnValueOnce({
        auth: { apiKey: 'super-secret-key-123' },
        api: { baseUrl: 'https://api.deepl.com/v2', usePro: true },
        defaults: {
          sourceLang: undefined,
          targetLangs: [],
          formality: 'default',
          preserveFormatting: true,
        },
        cache: { enabled: true, maxSize: 1024, ttl: 2592000 },
        output: { format: 'text', color: true, verbose: false },
        watch: { debounceMs: 500, autoCommit: false, pattern: '**/*' },
      });

      const config = (await configCommand.get()) as Record<string, unknown>;

      expect(JSON.stringify(config)).not.toContain('super-secret-key-123');
      const auth = config['auth'] as Record<string, unknown>;
      expect(auth['apiKey']).toBe('supe...-123');
    });
  });

  describe('set()', () => {
    it('should set config value', async () => {
      await configCommand.set('defaults.sourceLang', 'en');

      expect(mockConfigService.set).toHaveBeenCalledWith(
        'defaults.sourceLang',
        'en'
      );
    });

    it('should set array values', async () => {
      await configCommand.set('defaults.targetLangs', 'es,fr,de');

      expect(mockConfigService.set).toHaveBeenCalledWith(
        'defaults.targetLangs',
        ['es', 'fr', 'de']
      );
    });

    it('should parse a single tms.allowedServers hostname as a one-element array', async () => {
      await configCommand.set('tms.allowedServers', 'tms.example.com');

      expect(mockConfigService.set).toHaveBeenCalledWith('tms.allowedServers', [
        'tms.example.com',
      ]);
    });

    it('should parse comma-separated tms.allowedServers hostnames as an array', async () => {
      await configCommand.set(
        'tms.allowedServers',
        'a.example.com,b.example.com'
      );

      expect(mockConfigService.set).toHaveBeenCalledWith('tms.allowedServers', [
        'a.example.com',
        'b.example.com',
      ]);
    });

    it('should set boolean values', async () => {
      await configCommand.set('cache.enabled', 'false');

      expect(mockConfigService.set).toHaveBeenCalledWith(
        'cache.enabled',
        false
      );
    });

    it('should coerce "true" to boolean true for known boolean keys', async () => {
      await configCommand.set('cache.enabled', 'true');
      expect(mockConfigService.set).toHaveBeenCalledWith('cache.enabled', true);
    });

    it('should coerce "false" to boolean false for all known boolean keys', async () => {
      const booleanKeys = [
        'api.usePro',
        'cache.enabled',
        'output.verbose',
        'output.color',
        'watch.autoCommit',
        'defaults.preserveFormatting',
      ];

      for (const key of booleanKeys) {
        (mockConfigService.set as jest.Mock).mockClear();
        await configCommand.set(key, 'false');
        expect(mockConfigService.set).toHaveBeenCalledWith(key, false);
      }
    });

    it('should coerce "true" to boolean true for all known boolean keys', async () => {
      const booleanKeys = [
        'api.usePro',
        'cache.enabled',
        'output.verbose',
        'output.color',
        'watch.autoCommit',
        'defaults.preserveFormatting',
      ];

      for (const key of booleanKeys) {
        (mockConfigService.set as jest.Mock).mockClear();
        await configCommand.set(key, 'true');
        expect(mockConfigService.set).toHaveBeenCalledWith(key, true);
      }
    });

    it('should not coerce "true" to boolean for non-boolean keys', async () => {
      await configCommand.set('auth.apiKey', 'true');
      expect(mockConfigService.set).toHaveBeenCalledWith('auth.apiKey', 'true');
    });

    it('should not coerce "false" to boolean for non-boolean keys', async () => {
      await configCommand.set('auth.apiKey', 'false');
      expect(mockConfigService.set).toHaveBeenCalledWith(
        'auth.apiKey',
        'false'
      );
    });

    it('should set number values', async () => {
      await configCommand.set('cache.maxSize', '2048');

      expect(mockConfigService.set).toHaveBeenCalledWith('cache.maxSize', 2048);
    });

    it('should coerce numeric strings for all known numeric keys', async () => {
      const numericKeys = ['cache.maxSize', 'cache.ttl', 'watch.debounceMs'];

      for (const key of numericKeys) {
        (mockConfigService.set as jest.Mock).mockClear();
        await configCommand.set(key, '42');
        expect(mockConfigService.set).toHaveBeenCalledWith(key, 42);
      }
    });

    it('should not coerce numeric strings for non-numeric keys', async () => {
      await configCommand.set('auth.apiKey', '12345');
      expect(mockConfigService.set).toHaveBeenCalledWith(
        'auth.apiKey',
        '12345'
      );
    });

    it('should pass non-boolean strings through for boolean keys', async () => {
      await configCommand.set('cache.enabled', 'yes');
      expect(mockConfigService.set).toHaveBeenCalledWith(
        'cache.enabled',
        'yes'
      );
    });

    it('should throw error for invalid key', async () => {
      (mockConfigService.set as jest.Mock).mockImplementationOnce(() => {
        throw new Error('Invalid config key');
      });

      await expect(configCommand.set('invalid.key', 'value')).rejects.toThrow(
        'Invalid config key'
      );
    });

    it('should throw error for invalid value', async () => {
      (mockConfigService.set as jest.Mock).mockImplementationOnce(() => {
        throw new Error(
          'Invalid language code "invalid" for "defaults.sourceLang". Run: deepl languages to see valid codes'
        );
      });

      await expect(
        configCommand.set('defaults.sourceLang', 'invalid')
      ).rejects.toThrow('Invalid language code');
    });
  });

  describe('list()', () => {
    it('should list all config values', async () => {
      (mockConfigService.get as jest.Mock).mockReturnValueOnce({
        auth: { apiKey: 'test-key' },
        api: { baseUrl: 'https://api.deepl.com/v2', usePro: true },
        defaults: {
          sourceLang: 'en',
          targetLangs: ['es', 'fr'],
          formality: 'default',
          preserveFormatting: true,
        },
        cache: { enabled: true, maxSize: 1024, ttl: 2592000 },
        output: { format: 'text', color: true, verbose: false },
        watch: { debounceMs: 500, autoCommit: false, pattern: '**/*' },
      });

      const config = await configCommand.list();

      expect(config).toHaveProperty('auth');
      expect(config).toHaveProperty('defaults');
      expect(config).toHaveProperty('cache');
    });

    it('should format config as readable key-value pairs', async () => {
      (mockConfigService.get as jest.Mock).mockReturnValueOnce({
        auth: { apiKey: 'test-key' },
        api: { baseUrl: 'https://api.deepl.com/v2', usePro: true },
        defaults: {
          sourceLang: 'en',
          targetLangs: ['es', 'fr'],
          formality: 'default',
          preserveFormatting: true,
        },
        cache: { enabled: true, maxSize: 1024, ttl: 2592000 },
        output: { format: 'text', color: true, verbose: false },
        watch: { debounceMs: 500, autoCommit: false, pattern: '**/*' },
      });

      const config = await configCommand.list();

      expect(config).toBeDefined();
    });

    it('should hide sensitive values like API keys', async () => {
      (mockConfigService.get as jest.Mock).mockReturnValueOnce({
        auth: { apiKey: 'super-secret-key-123' },
        api: { baseUrl: 'https://api.deepl.com/v2', usePro: true },
        defaults: {
          sourceLang: undefined,
          targetLangs: [],
          formality: 'default',
          preserveFormatting: true,
        },
        cache: { enabled: true, maxSize: 1024, ttl: 2592000 },
        output: { format: 'text', color: true, verbose: false },
        watch: { debounceMs: 500, autoCommit: false, pattern: '**/*' },
      });

      const config = await configCommand.list();

      // Should mask API key
      expect(JSON.stringify(config)).not.toContain('super-secret-key-123');
    });
  });

  describe('formatValue()', () => {
    it('should format a single config value with key', () => {
      const result = configCommand.formatValue('cache.enabled', true);
      expect(result).toBe('cache.enabled = true');
    });

    it('should show (not set) for undefined value', () => {
      const result = configCommand.formatValue(
        'defaults.sourceLang',
        undefined
      );
      expect(result).toBe('defaults.sourceLang = (not set)');
    });

    it('should format string value', () => {
      const result = configCommand.formatValue('defaults.formality', 'default');
      expect(result).toBe('defaults.formality = default');
    });

    it('should delegate to formatConfig when key is undefined', () => {
      const config = { auth: { apiKey: 'test' }, cache: { enabled: true } };
      const result = configCommand.formatValue(undefined, config);
      expect(result).toContain('auth.apiKey');
      expect(result).toContain('cache.enabled');
    });
  });

  describe('formatConfig()', () => {
    it('should flatten nested config to key=value pairs', () => {
      const config = {
        auth: { apiKey: 'test-key' },
        cache: { enabled: true, maxSize: 1024 },
        defaults: { targetLangs: ['es', 'fr'] },
      };
      const result = configCommand.formatConfig(config);

      expect(result).toContain('auth.apiKey = "test-key"');
      expect(result).toContain('cache.enabled = true');
      expect(result).toContain('cache.maxSize = 1024');
      expect(result).toContain('defaults.targetLangs = ["es","fr"]');
    });

    it('should handle empty config', () => {
      const result = configCommand.formatConfig({});
      expect(result).toBe('');
    });

    it('should handle deeply nested config', () => {
      const config = { a: { b: { c: 'deep' } } };
      const result = configCommand.formatConfig(config);
      expect(result).toContain('a.b.c = "deep"');
    });
  });

  describe('reset()', () => {
    it('should reset config to defaults', async () => {
      await configCommand.reset();

      expect(mockConfigService.clear).toHaveBeenCalled();
    });

    it('should handle reset errors', async () => {
      (mockConfigService.clear as jest.Mock).mockImplementationOnce(() => {
        throw new Error('Failed to reset');
      });

      await expect(configCommand.reset()).rejects.toThrow('Failed to reset');
    });
  });

  describe('resolvedEndpoint()', () => {
    const originalEnvKey = process.env['DEEPL_API_KEY'];

    afterEach(() => {
      if (originalEnvKey === undefined) delete process.env['DEEPL_API_KEY'];
      else process.env['DEEPL_API_KEY'] = originalEnvKey;
    });

    function withConfig(values: Record<string, unknown>): void {
      (mockConfigService.getValue as jest.Mock).mockImplementation(
        (key: string) => values[key]
      );
      Object.defineProperty(mockConfigService, 'configFilePath', {
        value: '/home/u/.config/deepl-cli/config.json',
        configurable: true,
      });
    }

    it('reports the --api-url override as the flag source', () => {
      withConfig({ 'auth.apiKey': 'k:fx' });
      expect(
        configCommand.resolvedEndpoint('https://proxy.example.com')
      ).toEqual({ url: 'https://proxy.example.com', source: 'flag' });
    });

    it('reports a non-standard api.baseUrl as the config source', () => {
      withConfig({
        'auth.apiKey': 'k:fx',
        'api.baseUrl': 'https://api-jp.deepl.com',
      });
      expect(configCommand.resolvedEndpoint()).toEqual({
        url: 'https://api-jp.deepl.com',
        source: 'config',
      });
    });

    it('routes a :fx config key to the free endpoint', () => {
      withConfig({
        'auth.apiKey': 'abc:fx',
        'api.baseUrl': 'https://api.deepl.com',
        'api.usePro': true,
      });
      expect(configCommand.resolvedEndpoint()).toEqual({
        url: 'https://api-free.deepl.com',
        source: 'key-suffix',
      });
    });

    it('falls back to DEEPL_API_KEY when the config holds no key', () => {
      withConfig({});
      process.env['DEEPL_API_KEY'] = 'from-env:fx';
      expect(configCommand.resolvedEndpoint().source).toBe('key-suffix');
    });

    it('prefers the config key over DEEPL_API_KEY, as requests do', () => {
      withConfig({ 'auth.apiKey': 'from-config' });
      process.env['DEEPL_API_KEY'] = 'from-env:fx';
      expect(configCommand.resolvedEndpoint()).toEqual({
        url: 'https://api.deepl.com',
        source: 'default',
      });
    });

    it('works with no key configured', () => {
      withConfig({ 'api.usePro': false });
      delete process.env['DEEPL_API_KEY'];
      expect(configCommand.resolvedEndpoint()).toEqual({
        url: 'https://api-free.deepl.com',
        source: 'use-pro',
      });
    });

    it('rejects an endpoint a request would reject', () => {
      withConfig({});
      delete process.env['DEEPL_API_KEY'];
      expect(() =>
        configCommand.resolvedEndpoint('http://evil.example.com')
      ).toThrow(/Insecure HTTP URL rejected/);
    });
  });

  describe('formatResolvedEndpoint()', () => {
    beforeEach(() => {
      Object.defineProperty(mockConfigService, 'configFilePath', {
        value: '/home/u/.config/deepl-cli/config.json',
        configurable: true,
      });
    });

    it.each([
      ['flag', 'https://x.test', 'https://x.test (flag: set by --api-url)'],
      [
        'config',
        'https://x.test',
        'https://x.test (config: set by api.baseUrl in /home/u/.config/deepl-cli/config.json)',
      ],
      [
        'key-suffix',
        'https://api-free.deepl.com',
        'https://api-free.deepl.com (key-suffix: the API key ends in :fx)',
      ],
      [
        'use-pro',
        'https://api-free.deepl.com',
        'https://api-free.deepl.com (use-pro: api.usePro is false)',
      ],
      ['default', 'https://api.deepl.com', 'https://api.deepl.com (default)'],
    ] as const)('renders the %s source on one line', (source, url, line) => {
      expect(configCommand.formatResolvedEndpoint({ url, source })).toBe(line);
    });
  });
});
