/**
 * Tests for tests/helpers/no-network-guard.cjs and its injection into the
 * processes the suite spawns.
 *
 * Every target used here fails without touching a real host if the guard
 * stops working: 192.0.2.1 is TEST-NET-1 and .invalid names never resolve.
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  NETWORK_GUARD,
  installNetworkGuard,
  isolateProxyEnvironment,
  recordedNetworkViolations,
  withNetworkGuard,
} from '../hermetic-deepl';

const CLI_PATH = path.join(process.cwd(), 'dist', 'cli', 'index.js');
const INSTALLED = "Symbol.for('deepl-cli.no-network-guard')";

const CONNECT_AND_REPORT = `
  const net = require('net');
  const target = JSON.parse(process.argv[1]);
  const socket = Array.isArray(target) ? net.connect(...target) : net.connect(target);
  const done = (result) => { console.log(JSON.stringify(result)); socket.destroy(); };
  socket.on('connect', () => done({ connected: true }));
  socket.on('error', (e) => done({ code: e.code, message: e.message }));
  socket.setTimeout(5000, () => done({ timeout: true }));
`;

interface ChildResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

describe('no-network guard', () => {
  let violationsDir: string;

  beforeEach(() => {
    violationsDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'deepl-cli-guard-test-')
    );
  });

  afterEach(() => {
    fs.rmSync(violationsDir, { recursive: true, force: true });
  });

  function guardedEnv(
    extra: Record<string, string> = {}
  ): Record<string, string | undefined> {
    const { DEEPL_TEST_ALLOW_NETWORK: _, ...inherited } = process.env;
    return {
      ...inherited,
      NODE_OPTIONS: `--require ${JSON.stringify(NETWORK_GUARD)}`,
      DEEPL_TEST_NETWORK_VIOLATIONS_DIR: violationsDir,
      JEST_WORKER_ID: 'guard-test',
      ...extra,
    };
  }

  function runNode(
    args: string[],
    env: Record<string, string | undefined>
  ): ChildResult {
    const result = spawnSync('node', args, {
      encoding: 'utf-8',
      env,
      timeout: 15000,
    });
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }

  function connect(target: unknown): {
    result: Record<string, unknown>;
    stderr: string;
  } {
    const child = runNode(
      ['-e', CONNECT_AND_REPORT, JSON.stringify(target)],
      guardedEnv()
    );
    return {
      result: JSON.parse(child.stdout.trim()) as Record<string, unknown>,
      stderr: child.stderr,
    };
  }

  function violations(): string {
    const file = path.join(violationsDir, 'guard-test.jsonl');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '';
  }

  describe('non-loopback targets', () => {
    it.each([
      ['an options object', { host: '192.0.2.1', port: 443 }, '192.0.2.1:443'],
      ['port and host arguments', [443, '192.0.2.1'], '192.0.2.1:443'],
      [
        'a host name',
        { host: 'deepl-guard-test.invalid', port: 443 },
        'deepl-guard-test.invalid:443',
      ],
    ])('should refuse %s, naming the target', (_label, target, named) => {
      const { result, stderr } = connect(target);

      expect(result['code']).toBe('ERR_TEST_NETWORK_BLOCKED');
      expect(result['message']).toContain(named);
      expect(stderr).toContain(
        `no-network-guard: blocked outbound connection to ${named}`
      );
      expect(violations()).toContain(`"target":"${named}"`);
    });

    it('should refuse an HTTPS request made through the tls stack', () => {
      const script = `
        require('https')
          .get('https://deepl-guard-test.invalid/v2/usage', () => console.log('RESPONSE'))
          .on('error', (e) => console.log(e.code));
      `;

      const child = runNode(['-e', script], guardedEnv());

      expect(child.stdout.trim()).toBe('ERR_TEST_NETWORK_BLOCKED');
      expect(violations()).toContain('deepl-guard-test.invalid:443');
    });

    it('should make a spawned CLI fail with the blocked host in its error', () => {
      const child = runNode(
        [
          CLI_PATH,
          '--max-retries',
          '0',
          'translate',
          'Hello',
          '--to',
          'es',
          '--api-url',
          'https://deepl-guard-test.invalid/v2',
        ],
        guardedEnv({
          DEEPL_API_KEY: 'guard-test-key:fx',
          DEEPL_CONFIG_DIR: violationsDir,
          NO_COLOR: '1',
        })
      );

      expect(child.status).toBe(5);
      expect(child.stderr).toContain(
        'blocked outbound connection to deepl-guard-test.invalid:443'
      );
      expect(violations()).toContain('deepl-guard-test.invalid:443');
    });
  });

  describe('loopback targets', () => {
    const LISTEN_AND_CONNECT = `
      const net = require('net');
      const host = process.argv[1];
      const server = net.createServer((s) => s.end()).listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        const socket = net.connect({ host, port });
        const done = (r) => { console.log(r); socket.destroy(); server.close(); };
        socket.on('connect', () => done('CONNECTED'));
        socket.on('error', (e) => done('ERROR ' + e.code));
      });
    `;

    it.each(['127.0.0.1', 'localhost'])('should allow %s', (host) => {
      const child = runNode(['-e', LISTEN_AND_CONNECT, host], guardedEnv());

      expect(child.stdout.trim()).toBe('CONNECTED');
      expect(violations()).toBe('');
    });

    it('should allow a Unix domain socket', () => {
      const { result } = connect({
        path: path.join(violationsDir, 'missing.sock'),
      });

      expect(result['code']).toBe('ENOENT');
      expect(violations()).toBe('');
    });
  });

  describe('opt-out', () => {
    it('should leave a process unguarded with DEEPL_TEST_ALLOW_NETWORK=1', () => {
      const probe = `console.log(process[${INSTALLED}] === true)`;

      const guarded = runNode(['-e', probe], guardedEnv());
      const optedOut = runNode(
        ['-e', probe],
        guardedEnv({ DEEPL_TEST_ALLOW_NETWORK: '1' })
      );

      expect(guarded.stdout.trim()).toBe('true');
      expect(optedOut.stdout.trim()).toBe('false');
    });
  });

  describe('injection', () => {
    it('should reach a child spawned without an explicit environment', () => {
      const result = spawnSync(
        'node',
        ['-e', `console.log(process[${INSTALLED}] === true)`],
        { encoding: 'utf-8', timeout: 15000 }
      );

      expect(result.stdout.trim()).toBe('true');
    });

    it('should guard a child given its own NODE_OPTIONS through withNetworkGuard', () => {
      const probe = `console.log(process[${INSTALLED}] === true)`;
      const env = (nodeOptions?: string) => ({
        ...guardedEnv(),
        NODE_OPTIONS: nodeOptions,
      });

      const replaced = runNode(['-e', probe], env('--max-old-space-size=512'));
      const wrapped = runNode(
        ['-e', probe],
        env(withNetworkGuard('--max-old-space-size=512'))
      );
      const bare = runNode(['-e', probe], env(withNetworkGuard()));

      expect(replaced.stdout.trim()).toBe('false');
      expect(wrapped.stdout.trim()).toBe('true');
      expect(bare.stdout.trim()).toBe('true');
    });

    it('should put the guard ahead of NODE_OPTIONS that were already set', () => {
      const saved = { ...process.env };
      try {
        delete process.env['DEEPL_TEST_NETWORK_VIOLATIONS_DIR'];
        process.env['NODE_OPTIONS'] = '--max-old-space-size=512';

        installNetworkGuard();

        expect(process.env['NODE_OPTIONS']).toBe(
          `--require ${JSON.stringify(NETWORK_GUARD)} --max-old-space-size=512`
        );
        expect(
          fs.existsSync(process.env['DEEPL_TEST_NETWORK_VIOLATIONS_DIR']!)
        ).toBe(true);
        fs.rmSync(process.env['DEEPL_TEST_NETWORK_VIOLATIONS_DIR']!, {
          recursive: true,
          force: true,
        });
      } finally {
        process.env = saved;
      }
    });

    it('should guard the run when a violations directory is left over from an earlier one', () => {
      const saved = { ...process.env };
      try {
        process.env['DEEPL_TEST_NETWORK_VIOLATIONS_DIR'] = violationsDir;
        delete process.env['NODE_OPTIONS'];

        installNetworkGuard();
        installNetworkGuard();

        expect(process.env['NODE_OPTIONS']).toBe(
          `--require ${JSON.stringify(NETWORK_GUARD)}`
        );
        expect(process.env['DEEPL_TEST_NETWORK_VIOLATIONS_DIR']).not.toBe(
          violationsDir
        );
        fs.rmSync(process.env['DEEPL_TEST_NETWORK_VIOLATIONS_DIR'], {
          recursive: true,
          force: true,
        });
      } finally {
        process.env = saved;
      }
    });
  });

  describe('run-level checks', () => {
    it('should collect the violations every worker recorded', () => {
      const saved = { ...process.env };
      try {
        fs.writeFileSync(
          path.join(violationsDir, '1.jsonl'),
          '{"target":"192.0.2.1:443"}\n'
        );
        fs.writeFileSync(
          path.join(violationsDir, '2.jsonl'),
          '{"target":"deepl-guard-test.invalid:443"}\n'
        );
        process.env['DEEPL_TEST_NETWORK_VIOLATIONS_DIR'] = violationsDir;

        expect(recordedNetworkViolations()).toBe(
          '{"target":"192.0.2.1:443"}\n{"target":"deepl-guard-test.invalid:443"}'
        );
      } finally {
        process.env = saved;
      }
    });

    it('should find none in an empty directory', () => {
      const saved = { ...process.env };
      try {
        process.env['DEEPL_TEST_NETWORK_VIOLATIONS_DIR'] = violationsDir;
        expect(recordedNetworkViolations()).toBe('');
      } finally {
        process.env = saved;
      }
    });

    it('should clear the proxy variables HttpClient reads', () => {
      const saved = { ...process.env };
      const names = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'];
      try {
        for (const name of names)
          process.env[name] = 'http://proxy.invalid:3128';

        isolateProxyEnvironment();

        for (const name of names) expect(process.env[name]).toBeUndefined();
      } finally {
        process.env = saved;
      }
    });
  });
});
