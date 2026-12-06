/**
 * Puts a `deepl` shim on PATH that execs this repo's built CLI, so tests that
 * shell out to the bare `deepl` command always run dist/cli/index.js — never a
 * globally installed copy, which may be absent (failing every such test with
 * "command not found") or a different version than the tree under test.
 *
 * The shim directory is created once per jest worker process and advertised
 * through DEEPL_CLI_TEST_SHIM so subsequent suites in the same worker reuse it.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const CLI_ENTRY = path.join(process.cwd(), 'dist', 'cli', 'index.js');

export default function installHermeticDeepl(): void {
  const existing = process.env['DEEPL_CLI_TEST_SHIM'];
  if (existing && fs.existsSync(path.join(existing, 'deepl'))) return;

  const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepl-cli-shim-'));
  fs.writeFileSync(
    path.join(shimDir, 'deepl'),
    `#!/bin/sh\nexec node "${CLI_ENTRY}" "$@"\n`,
    {
      mode: 0o755,
    }
  );
  process.env['DEEPL_CLI_TEST_SHIM'] = shimDir;
  process.env['PATH'] =
    `${shimDir}${path.delimiter}${process.env['PATH'] ?? ''}`;
}

/**
 * Removes real credentials and the real config directory from the environment
 * the suite inherits.
 *
 * nock cannot intercept across a process boundary, so a spawned CLI holding a
 * working DEEPL_API_KEY reaches the live API and the real cache. Suites that
 * need a key pass one explicitly, which still overrides this.
 */
export function isolateCredentialEnvironment(): void {
  delete process.env['DEEPL_API_KEY'];
  delete process.env['TMS_API_KEY'];
  delete process.env['TMS_TOKEN'];

  process.env['DEEPL_CONFIG_DIR'] ??= fs.mkdtempSync(
    path.join(os.tmpdir(), 'deepl-cli-test-config-')
  );
}

/**
 * Removes the proxy variables HttpClient honours. The suite's only server is on
 * loopback, which HttpClient would otherwise send to the proxy unless NO_PROXY
 * names it, and the network guard refuses the proxy.
 */
export function isolateProxyEnvironment(): void {
  for (const name of [
    'HTTPS_PROXY',
    'https_proxy',
    'HTTP_PROXY',
    'http_proxy',
  ]) {
    delete process.env[name];
  }
}

export const NETWORK_GUARD = path.join(
  process.cwd(),
  'tests',
  'helpers',
  'no-network-guard.cjs'
);

/**
 * Preloads tests/helpers/no-network-guard.cjs into every process the suite
 * spawns, and gives it a directory to record refused connections in.
 *
 * The guard goes first in NODE_OPTIONS so any --require already there loads
 * after it and wraps it, which lets connection-logging instrumentation see the
 * attempts the guard refuses.
 */
export function installNetworkGuard(): void {
  process.env['DEEPL_TEST_NETWORK_VIOLATIONS_DIR'] = fs.mkdtempSync(
    path.join(os.tmpdir(), 'deepl-cli-network-violations-')
  );
  const nodeOptions = process.env['NODE_OPTIONS'];
  if (!nodeOptions?.includes(JSON.stringify(NETWORK_GUARD))) {
    process.env['NODE_OPTIONS'] = withNetworkGuard(nodeOptions);
  }
}

/**
 * Every refused connection recorded under DEEPL_TEST_NETWORK_VIOLATIONS_DIR,
 * including those from a process that outlived the test that spawned it.
 */
export function recordedNetworkViolations(): string {
  const dir = process.env['DEEPL_TEST_NETWORK_VIOLATIONS_DIR'];
  if (!dir || !fs.existsSync(dir)) return '';
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.jsonl'))
    .sort()
    .map((name) => fs.readFileSync(path.join(dir, name), 'utf-8').trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * NODE_OPTIONS for a child whose environment sets its own: the guard's
 * --require, then `nodeOptions`. A child given NODE_OPTIONS without it runs
 * unguarded.
 */
export function withNetworkGuard(nodeOptions?: string): string {
  const preload = `--require ${JSON.stringify(NETWORK_GUARD)}`;
  return nodeOptions ? `${preload} ${nodeOptions}` : preload;
}
