import { validateSyncConfig } from '../../../src/sync/sync-config';
import { ConfigError } from '../../../src/utils/errors';

function configWith(
  bucketExtra: Record<string, unknown>
): Record<string, unknown> {
  return {
    version: 1,
    source_locale: 'en',
    target_locales: ['de'],
    buckets: {
      json: {
        include: ['locales/en.json'],
        ...bucketExtra,
      },
    },
  };
}

function configError(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected a ConfigError');
}

describe('buckets.<format>.exclude_keys', () => {
  it('should accept a list of key-path globs', () => {
    const config = validateSyncConfig(
      configWith({ exclude_keys: ['$schema', 'brand.*', '**.url'] })
    );
    expect(config.buckets['json']!.exclude_keys).toEqual([
      '$schema',
      'brand.*',
      '**.url',
    ]);
  });

  it('should suggest exclude_keys for a misspelling', () => {
    const error = configError(() =>
      validateSyncConfig(configWith({ exclude_key: ['x'] }))
    );
    expect(error.message).toContain('Unknown field "exclude_key"');
    expect(error.suggestion).toContain('Did you mean "exclude_keys"?');
  });

  it('should reject a value that is not a list', () => {
    const error = configError(() =>
      validateSyncConfig(configWith({ exclude_keys: 'brand.*' }))
    );
    expect(error.message).toContain('exclude_keys');
  });

  it('should reject a non-string or empty entry', () => {
    expect(() =>
      validateSyncConfig(configWith({ exclude_keys: [42] }))
    ).toThrow(ConfigError);
    expect(() =>
      validateSyncConfig(configWith({ exclude_keys: [''] }))
    ).toThrow(ConfigError);
  });

  it('should reject a pattern over the glob length limit', () => {
    const error = configError(() =>
      validateSyncConfig(configWith({ exclude_keys: ['a'.repeat(4097)] }))
    );
    expect(error.message).toContain('buckets.json.exclude_keys');
  });

  it('should reject a brace bomb', () => {
    const error = configError(() =>
      validateSyncConfig(configWith({ exclude_keys: ['{a,b}'.repeat(20)] }))
    );
    expect(error.message).toContain('buckets.json.exclude_keys');
  });
});
