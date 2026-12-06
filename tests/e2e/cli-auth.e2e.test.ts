/**
 * E2E Tests for Auth Command
 * Tests the `deepl auth` command end-to-end
 */

import {
  createTestConfigDir,
  makeNodeRunCLI,
  startMockDeepLServer,
  writeBaseUrlConfig,
  type MockDeepLServer,
} from '../helpers';

describe('Auth Command E2E', () => {
  const testConfig = createTestConfigDir('e2e-auth');
  const { runCLI, runCLIAll, runCLIExpectError, runCLIWithStdin } =
    makeNodeRunCLI(testConfig.path, { excludeApiKey: true });
  let server: MockDeepLServer;

  beforeAll(async () => {
    server = await startMockDeepLServer({ rejectAuth: true });
    writeBaseUrlConfig(testConfig.path, server.baseUrl);
  });

  afterAll(() => {
    server?.stop();
    testConfig.cleanup();
  });

  describe('auth --help', () => {
    it('should display help text', () => {
      const output = runCLI('auth --help');

      expect(output).toContain('Usage:');
      expect(output).toContain('auth');
      expect(output).toContain('Options:');
    });

    it('should describe the command', () => {
      const output = runCLI('auth --help');

      expect(output).toMatch(/auth|api key|manage/i);
    });

    it('should list subcommands', () => {
      const output = runCLI('auth --help');

      expect(output).toContain('Commands:');
    });
  });

  describe('auth show', () => {
    it('should show "No API key set" when no key configured', () => {
      expect.assertions(1);
      // Clear any existing key first
      try {
        runCLI('auth clear');
      } catch {
        // Ignore
      }

      const output = runCLI('auth show');
      expect(output).toContain('No API key set');
    });

    it('should exit successfully', () => {
      const result = runCLIExpectError('auth show');
      expect(result.status).toBe(0);
    });
  });

  describe('auth clear', () => {
    it('should clear API key successfully', () => {
      const output = runCLIAll('auth clear');
      expect(output).toContain('API key removed');
    });
  });

  describe('auth set-key', () => {
    it('should reject empty API key', () => {
      const result = runCLIWithStdin('auth set-key --from-stdin', '\n');

      expect(result.status).toBeGreaterThan(0);
      expect(result.output).toContain('API key cannot be empty');
    });

    // set-key validates against the API before persisting, so a
    // well-formed-but-wrong key is refused by the service rather than locally.
    it('should reject a key the API does not accept', () => {
      const result = runCLIWithStdin(
        'auth set-key --from-stdin',
        'invalid-key-123\n'
      );

      expect(result.status).toBe(2);
      expect(result.output).toContain('Authentication failed');
      expect(runCLI('auth show')).toContain('No API key set');
    });

    it('refuses a key passed as an argument without echoing it', () => {
      const result = runCLIExpectError('auth set-key invalid-key-123');

      expect(result.status).toBe(6);
      expect(result.output).toContain('no longer be passed as an argument');
      expect(result.output).toContain('--from-stdin');
      expect(result.output).not.toContain('invalid-key-123');
    });
  });

  describe('auth command structure', () => {
    it('should be registered as a command', () => {
      const helpOutput = runCLI('--help');

      expect(helpOutput).toContain('auth');
    });

    it('should show auth in main help with description', () => {
      const helpOutput = runCLI('--help');

      expect(helpOutput).toMatch(/auth/i);
    });
  });
});
