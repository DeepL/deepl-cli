import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const SERVER_SCRIPT = path.join(
  process.cwd(),
  'tests',
  'e2e',
  'mock-deepl-server.cjs'
);

export interface MockDeepLServerOptions {
  /** Answer every DeepL API route with the live API's invalid-key 403. */
  rejectAuth?: boolean;
}

export interface MockDeepLServer {
  baseUrl: string;
  stop: () => void;
}

/**
 * Starts tests/e2e/mock-deepl-server.cjs in its own process, so CLI children
 * spawned by a test can reach it over loopback.
 */
export function startMockDeepLServer(
  options: MockDeepLServerOptions = {}
): Promise<MockDeepLServer> {
  const args = [
    SERVER_SCRIPT,
    ...(options.rejectAuth ? ['--reject-auth'] : []),
  ];
  const child = spawn('node', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const stop = (): void => {
    child.kill('SIGTERM');
  };

  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => {
      stop();
      reject(new Error('Mock DeepL server did not start within 15s'));
    }, 15000);

    child.stdout.on('data', (data: Buffer) => {
      output += data.toString();
      const match = output.match(/PORT=(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve({ baseUrl: `http://127.0.0.1:${match[1]}`, stop });
      }
    });
    child.stderr.on('data', (data: Buffer) => {
      process.stderr.write(`[mock-deepl-server] ${data.toString()}`);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Mock DeepL server exited with code ${code}`));
    });
  });
}

/** Points every CLI run that uses this config directory at baseUrl. */
export function writeBaseUrlConfig(configDir: string, baseUrl: string): void {
  fs.writeFileSync(
    path.join(configDir, 'config.json'),
    JSON.stringify({ api: { baseUrl, usePro: false } }, null, 2),
    { mode: 0o600 }
  );
}
