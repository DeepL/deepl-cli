/**
 * E2E subprocess test for `deepl sync --watch`.
 *
 * Runs the built CLI as a child process so signal handling, chokidar, and
 * the real event loop are all exercised. Everything stays in --dry-run mode
 * so no API calls happen and no external mock server is required.
 */

import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const CLI_PATH = path.join(process.cwd(), 'dist/cli/index.js');

describe('deepl sync --watch (subprocess)', () => {
  let tmpDir: string;
  let configDir: string;
  let child: ChildProcess | null = null;
  let combined = '';

  beforeEach(() => {
    // Own config dir per CLAUDE.md's isolation rule. Without it this
    // subprocess inherits the shared config, and the auth-mutating e2e suites
    // running alongside (cli-auth, cli-batch, cli-workflow, cli-voice,
    // cli-describe all clear or set the key) could remove the stored key
    // mid-test. A stored key takes precedence over DEEPL_API_KEY, so the
    // watch process would then die on an auth error and never reach the
    // graceful SIGTERM path this test asserts.
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepl-sync-watch-cfg-'));
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepl-sync-watch-'));
    const localesDir = path.join(tmpDir, 'locales');
    fs.mkdirSync(localesDir, { recursive: true });
    fs.writeFileSync(
      path.join(localesDir, 'en.json'),
      JSON.stringify({ greeting: 'Hello' }, null, 2) + '\n'
    );
    fs.writeFileSync(
      path.join(tmpDir, '.deepl-sync.yaml'),
      [
        'version: 1',
        'source_locale: en',
        'target_locales:',
        '  - de',
        'buckets:',
        '  json:',
        '    include:',
        '      - "locales/en.json"',
        '',
      ].join('\n')
    );
    combined = '';
  });

  afterEach(async () => {
    if (child && !child.killed && child.exitCode === null) {
      child.kill('SIGKILL');
      await new Promise<void>((resolve) => {
        if (child?.exitCode === null) {
          child.once('exit', () => resolve());
        } else {
          resolve();
        }
      });
    }
    child = null;
    if (fs.existsSync(tmpDir))
      fs.rmSync(tmpDir, { recursive: true, force: true });
    if (fs.existsSync(configDir))
      fs.rmSync(configDir, { recursive: true, force: true });
  });

  function waitForMarker(
    marker: RegExp,
    timeoutMs: number,
    onPoll?: () => void
  ): Promise<boolean> {
    return new Promise((resolve) => {
      const start = Date.now();
      const check = (): void => {
        if (marker.test(combined)) return resolve(true);
        if (Date.now() - start >= timeoutMs) return resolve(false);
        onPoll?.();
        setTimeout(check, 50);
      };
      check();
    });
  }

  it('picks up a source-file change and emits sync-triggered output, then exits cleanly on SIGTERM', async () => {
    child = spawn(
      'node',
      [CLI_PATH, 'sync', '--watch', '--dry-run', '--debounce', '150'],
      {
        cwd: tmpDir,
        env: {
          ...process.env,
          DEEPL_CONFIG_DIR: configDir,
          DEEPL_API_KEY: 'test-key-for-watch:fx',
          NO_COLOR: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    const exitPromise = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolve) => {
      child!.once('exit', (code, signal) => resolve({ code, signal }));
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      combined += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      combined += chunk.toString();
    });

    const watching = await waitForMarker(/Watching .* pattern/i, 15000);
    if (!watching) {
      throw new Error(`No watch banner. Output:\n${combined}`);
    }

    // The banner is printed before chokidar is ready, and ignoreInitial drops
    // anything that happens during its initial scan, so one early write can go
    // unnoticed. Rewrite the source with new content every half second until
    // the watcher reports the change.
    const sourcePath = path.join(tmpDir, 'locales', 'en.json');
    let edits = 0;
    let lastEditAt = 0;
    const editSource = (): void => {
      if (Date.now() - lastEditAt < 500) return;
      lastEditAt = Date.now();
      edits++;
      fs.writeFileSync(
        sourcePath,
        JSON.stringify(
          { greeting: 'Hello', farewell: `Goodbye ${edits}` },
          null,
          2
        ) + '\n'
      );
    };
    const detected = await waitForMarker(
      /Change detected, syncing\.\.\./,
      30000,
      editSource
    );
    if (!detected) {
      throw new Error(
        `Change not detected after ${edits} edit(s). Output:\n${combined}`
      );
    }

    child.kill('SIGTERM');
    let exitTimer: NodeJS.Timeout | undefined;
    const exit = await Promise.race([
      exitPromise,
      new Promise<'timeout'>((resolve) => {
        exitTimer = setTimeout(() => resolve('timeout'), 15000);
      }),
    ]);
    clearTimeout(exitTimer);

    const outcome =
      exit === 'timeout'
        ? 'no exit within 15000ms of SIGTERM'
        : `exit code ${String(exit.code)}, signal ${String(exit.signal)}`;
    if (exit === 'timeout' || exit.code !== 0) {
      throw new Error(
        `Expected a clean exit after SIGTERM, got ${outcome}. Output:\n${combined}`
      );
    }
    expect(exit).toEqual({ code: 0, signal: null });
  }, 75000);
});
