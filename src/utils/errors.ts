/**
 * Custom Error Classes for DeepL CLI
 * Typed errors with associated exit codes for robust classification.
 *
 * Exit code values mirror the ExitCode enum (see exit-codes.ts):
 *   2 = AuthError, 3 = RateLimitError, 4 = QuotaError,
 *   5 = NetworkError, 6 = InvalidInput, 7 = ConfigError
 */

export abstract class DeepLCLIError extends Error {
  abstract readonly exitCode: number;
  readonly suggestion?: string;

  constructor(message: string, suggestion?: string) {
    super(message);
    this.name = this.constructor.name;
    this.suggestion = suggestion;
  }
}

export class AuthError extends DeepLCLIError {
  readonly exitCode = 2;
  constructor(message: string, suggestion?: string) {
    super(
      message,
      suggestion ??
        'Run: deepl init (setup wizard), or pipe a key: deepl auth set-key --from-stdin < keyfile'
    );
  }
}

/**
 * The API rejected the key because it belongs to the other plan's host (a Free
 * key sent to api.deepl.com, or a Pro key to api-free.deepl.com). The key is
 * valid, so the suggestion points at endpoint settings rather than the key.
 */
export class WrongEndpointError extends AuthError {
  constructor(message: string, suggestion: string) {
    super(message, suggestion);
    this.name = 'WrongEndpoint';
  }
}

export class RateLimitError extends DeepLCLIError {
  readonly exitCode = 3;
  constructor(message: string, suggestion?: string) {
    super(
      message,
      suggestion ??
        'Wait a moment and retry, or reduce concurrency with --concurrency flag'
    );
  }
}

export class QuotaError extends DeepLCLIError {
  readonly exitCode = 4;
  constructor(message: string, suggestion?: string) {
    super(
      message,
      suggestion ??
        'Run: deepl usage to check your limits, or upgrade your plan at https://www.deepl.com/pro'
    );
  }
}

export class NetworkError extends DeepLCLIError {
  readonly exitCode = 5;
  constructor(message: string, suggestion?: string) {
    super(
      message,
      suggestion ??
        'Check your internet connection and proxy settings (HTTPS_PROXY or HTTP_PROXY environment variable)'
    );
  }
}

export class ValidationError extends DeepLCLIError {
  readonly exitCode = 6;
}

export class ConfigError extends DeepLCLIError {
  readonly exitCode = 7;
}

export class VoiceError extends DeepLCLIError {
  readonly exitCode = 9;
  constructor(message: string, suggestion?: string) {
    super(
      message,
      suggestion ??
        'The Voice API requires a DeepL Pro or Enterprise plan. Visit https://www.deepl.com/pro to upgrade.'
    );
  }
}

export class SyncDriftError extends DeepLCLIError {
  readonly exitCode = 10;
  constructor(message: string, suggestion?: string) {
    super(message, suggestion ?? 'Run: deepl sync to update translations');
  }
}

export class SyncConflictError extends DeepLCLIError {
  readonly exitCode = 11;
  constructor(message: string, suggestion?: string) {
    super(
      message,
      suggestion ??
        'Edit .deepl-sync.lock to resolve conflict markers manually, then run `deepl sync` to fill gaps.'
    );
    // Preserve the existing JSON error-envelope code "SyncConflict" (the
    // class-name-based default would emit "SyncConflictError" and break the
    // envelope schema tests). The envelope serializer reads `err.name`.
    this.name = 'SyncConflict';
  }
}

export class SyncPartialFailureError extends DeepLCLIError {
  readonly exitCode = 12;
  constructor(message: string, suggestion?: string) {
    super(
      message,
      suggestion ??
        'Inspect the per-locale error report in the sync output, then re-run `deepl sync --locale <failed>` to retry just the failed locales.'
    );
    // Match the SyncConflictError envelope-naming pattern so the JSON
    // error envelope emits `code: "SyncPartialFailure"` rather than
    // `SyncPartialFailureError`.
    this.name = 'SyncPartialFailure';
  }
}
