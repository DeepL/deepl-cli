import { exec, execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

export interface CLIRunOptions {
  env?: Record<string, string | undefined>;
  apiKey?: string;
  excludeApiKey?: boolean;
  timeout?: number;
  noColor?: boolean;
  stdio?: string | string[];
}

export interface CLIErrorResult {
  status: number;
  output: string;
}

export interface CLIAsyncResult extends CLIErrorResult {
  stdout: string;
  stderr: string;
}

export interface TestConfigDir {
  path: string;
  cleanup: () => void;
}

const CLI_PATH = path.join(process.cwd(), 'dist/cli/index.js');

/**
 * How long an async CLI run may take before it counts as hung. It is far above
 * a normal run, even on a loaded CI runner, so it only ends a process that
 * would never exit. A test awaiting such a run needs a jest timeout above it.
 */
export const CLI_HANG_TIMEOUT_MS = 20_000;

/** A jest test timeout that leaves room for one async CLI run to be killed. */
export const CLI_TEST_TIMEOUT_MS = CLI_HANG_TIMEOUT_MS + 10_000;

export function createTestConfigDir(label: string): TestConfigDir {
  const dirPath = path.join(
    os.tmpdir(),
    `.deepl-cli-test-${label}-${Date.now()}`
  );
  fs.mkdirSync(dirPath, { recursive: true });
  return {
    path: dirPath,
    cleanup: () => {
      if (fs.existsSync(dirPath)) {
        fs.rmSync(dirPath, { recursive: true, force: true });
      }
    },
  };
}

export function createTestDir(label: string): TestConfigDir {
  const dirPath = path.join(os.tmpdir(), `.deepl-cli-${label}-${Date.now()}`);
  fs.mkdirSync(dirPath, { recursive: true });
  return {
    path: dirPath,
    cleanup: () => {
      if (fs.existsSync(dirPath)) {
        fs.rmSync(dirPath, { recursive: true, force: true });
      }
    },
  };
}

function buildEnv(
  configDir: string,
  options: CLIRunOptions = {}
): Record<string, string | undefined> {
  let baseEnv: Record<string, string | undefined> = { ...process.env };

  if (options.excludeApiKey) {
    const { DEEPL_API_KEY: _, ...rest } = baseEnv;
    baseEnv = rest;
  }

  return {
    ...baseEnv,
    DEEPL_CONFIG_DIR: configDir,
    ...(options.noColor && { NO_COLOR: '1' }),
    ...(options.apiKey !== undefined && { DEEPL_API_KEY: options.apiKey }),
    ...options.env,
  };
}

export function makeRunCLI(
  configDir: string,
  defaultOptions: CLIRunOptions = {}
) {
  function mergeOptions(options: CLIRunOptions): CLIRunOptions {
    return {
      ...defaultOptions,
      ...options,
      env: { ...defaultOptions.env, ...options.env },
    };
  }

  /**
   * Run a CLI command capturing stdout only.
   * For integration tests, pass the full command (e.g., 'deepl translate --help').
   */
  function runCLI(command: string, options: CLIRunOptions = {}): string {
    const merged = mergeOptions(options);
    return execSync(command, {
      encoding: 'utf-8',
      env: buildEnv(configDir, merged),
      ...(merged.timeout ? { timeout: merged.timeout } : {}),
    });
  }

  /**
   * Run a CLI command capturing both stdout and stderr (merged via 2>&1).
   */
  function runCLIAll(command: string, options: CLIRunOptions = {}): string {
    const merged = mergeOptions(options);
    return execSync(`${command} 2>&1`, {
      encoding: 'utf-8',
      shell: '/bin/sh',
      env: buildEnv(configDir, merged),
      ...(merged.timeout ? { timeout: merged.timeout } : {}),
    });
  }

  /**
   * Run a CLI command expecting it to fail.
   * Returns the exit status and combined output instead of throwing.
   */
  function runCLIExpectError(
    command: string,
    options: CLIRunOptions = {}
  ): CLIErrorResult {
    const merged = mergeOptions(options);
    try {
      const output = execSync(command, {
        encoding: 'utf-8',
        env: buildEnv(configDir, merged),
        ...(merged.timeout ? { timeout: merged.timeout } : {}),
      });
      return { status: 0, output };
    } catch (error: any) {
      return {
        /* eslint-disable @typescript-eslint/prefer-nullish-coalescing --
           intentional: a status of 0 in the catch path should become 1, and an
           empty stderr should fall through to stdout */
        status: error.status || 1,
        output: error.stderr?.toString() || error.stdout?.toString() || '',
        /* eslint-enable @typescript-eslint/prefer-nullish-coalescing */
      };
    }
  }

  /**
   * Run a CLI command with piped stdin using bash.
   */
  function runCLIWithStdin(
    command: string,
    stdin: string,
    options: CLIRunOptions = {}
  ): CLIErrorResult {
    const merged = mergeOptions(options);
    try {
      const output = execSync(command, {
        encoding: 'utf-8',
        input: stdin,
        env: buildEnv(configDir, merged),
        ...(merged.timeout ? { timeout: merged.timeout } : {}),
      });
      return { status: 0, output };
    } catch (error: any) {
      return {
        /* eslint-disable @typescript-eslint/prefer-nullish-coalescing --
           intentional: a status of 0 in the catch path should become 1, and an
           empty stderr should fall through to stdout */
        status: error.status || 1,
        output: error.stderr?.toString() || error.stdout?.toString() || '',
        /* eslint-enable @typescript-eslint/prefer-nullish-coalescing */
      };
    }
  }

  return { runCLI, runCLIAll, runCLIExpectError, runCLIWithStdin };
}

export function makeNodeRunCLI(
  configDir: string,
  defaultOptions: CLIRunOptions = {}
) {
  const cliPath = CLI_PATH;

  function mergeOptions(options: CLIRunOptions): CLIRunOptions {
    return {
      ...defaultOptions,
      ...options,
      env: { ...defaultOptions.env, ...options.env },
    };
  }

  function runCLI(args: string, options: CLIRunOptions = {}): string {
    const merged = mergeOptions(options);
    return execSync(`node ${cliPath} ${args}`, {
      encoding: 'utf-8',
      env: buildEnv(configDir, merged),
      ...(merged.timeout ? { timeout: merged.timeout } : {}),
    });
  }

  function runCLIAll(args: string, options: CLIRunOptions = {}): string {
    const merged = mergeOptions(options);
    return execSync(`node ${cliPath} ${args} 2>&1`, {
      encoding: 'utf-8',
      shell: '/bin/sh',
      env: buildEnv(configDir, merged),
      ...(merged.timeout ? { timeout: merged.timeout } : {}),
    });
  }

  function runCLIExpectError(
    args: string,
    options: CLIRunOptions = {}
  ): CLIErrorResult {
    const merged = mergeOptions(options);
    try {
      const output = execSync(`node ${cliPath} ${args}`, {
        encoding: 'utf-8',
        env: buildEnv(configDir, merged),
        ...(merged.timeout ? { timeout: merged.timeout } : {}),
      });
      return { status: 0, output };
    } catch (error: any) {
      return {
        /* eslint-disable @typescript-eslint/prefer-nullish-coalescing --
           intentional: a status of 0 in the catch path should become 1, and an
           empty stderr should fall through to stdout */
        status: error.status || 1,
        output: error.stderr?.toString() || error.stdout?.toString() || '',
        /* eslint-enable @typescript-eslint/prefer-nullish-coalescing */
      };
    }
  }

  /**
   * Run a CLI command without blocking the test process, expecting any exit
   * status. Resolves with the status, both streams, and `output` (stderr, or
   * stdout when stderr is empty, as in runCLIExpectError). A run still going
   * after `timeout` (default CLI_HANG_TIMEOUT_MS) is killed and rejects with
   * the output it printed, so a hang never passes as an ordinary failure.
   */
  function runCLIAsync(
    args: string,
    options: CLIRunOptions = {}
  ): Promise<CLIAsyncResult> {
    const merged = mergeOptions(options);
    const timeout = merged.timeout ?? CLI_HANG_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      exec(
        `node ${cliPath} ${args}`,
        { encoding: 'utf-8', env: buildEnv(configDir, merged), timeout },
        (error, stdout, stderr) => {
          if (error?.killed || error?.signal) {
            reject(
              new Error(
                `deepl ${args} did not exit within ${timeout} ms and was killed ` +
                  `(${error.signal ?? 'unknown signal'}). Output so far:\n` +
                  `${stdout}${stderr}`
              )
            );
            return;
          }
          resolve({
            status: error?.code !== undefined ? Number(error.code) : 0,
            output: stderr || stdout,
            stdout,
            stderr,
          });
        }
      );
    });
  }

  function runCLIPipe(
    stdin: string,
    args: string,
    options: CLIRunOptions = {}
  ): string {
    const merged = mergeOptions(options);
    return execSync(`node ${cliPath} ${args}`, {
      encoding: 'utf-8',
      input: stdin,
      env: buildEnv(configDir, merged),
      ...(merged.timeout ? { timeout: merged.timeout } : {}),
    });
  }

  function runCLIWithStdin(
    args: string,
    stdin: string,
    options: CLIRunOptions = {}
  ): CLIErrorResult {
    const merged = mergeOptions(options);
    try {
      const output = execSync(`node ${cliPath} ${args}`, {
        encoding: 'utf-8',
        input: stdin,
        env: buildEnv(configDir, merged),
        ...(merged.timeout ? { timeout: merged.timeout } : {}),
      });
      return { status: 0, output };
    } catch (error: any) {
      return {
        /* eslint-disable @typescript-eslint/prefer-nullish-coalescing --
           intentional: a status of 0 in the catch path should become 1, and an
           empty stderr should fall through to stdout */
        status: error.status || 1,
        output: error.stderr?.toString() || error.stdout?.toString() || '',
        /* eslint-enable @typescript-eslint/prefer-nullish-coalescing */
      };
    }
  }

  return {
    runCLI,
    runCLIAll,
    runCLIAsync,
    runCLIExpectError,
    runCLIPipe,
    runCLIWithStdin,
  };
}
