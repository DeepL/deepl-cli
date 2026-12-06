/**
 * Preloaded through NODE_OPTIONS into every process the test suite spawns.
 * Refuses outbound TCP connections to anything but loopback, so a CLI child
 * cannot reach the live DeepL API (or any other remote host) from a test.
 *
 * A refused connection fails the way an unreachable host would, and is also
 * printed to stderr and appended to
 * $DEEPL_TEST_NETWORK_VIOLATIONS_DIR/<JEST_WORKER_ID>.jsonl, which
 * tests/setup.ts checks after each test, so a test that tolerates any failure
 * still fails.
 *
 * DEEPL_TEST_ALLOW_NETWORK=1 in a child's environment leaves it unguarded, for
 * a test that is deliberately live.
 */

'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');

const INSTALLED = Symbol.for('deepl-cli.no-network-guard');

function isLoopbackHost(host) {
  const h = String(host).toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost')) {
    return true;
  }
  if (h === '::1' || h === '0:0:0:0:0:0:0:1' || h === '0.0.0.0' || h === '::') {
    return true;
  }
  return /^(::ffff:)?127\.\d+\.\d+\.\d+$/.test(h);
}

/** Returns "host:port" for a non-loopback TCP target, or null when allowed. */
function blockedTarget(args) {
  let first = args[0];
  if (Array.isArray(first)) {
    first = first[0];
  }

  let host;
  let port;
  if (first !== null && typeof first === 'object') {
    if (first.path !== undefined && first.path !== null) {
      return null;
    }
    host = first.host;
    port = first.port;
  } else if (typeof first === 'number' || /^\d+$/.test(String(first))) {
    port = first;
    host = typeof args[1] === 'string' ? args[1] : undefined;
  } else {
    return null;
  }

  if (host === undefined || host === null || host === '') {
    return null;
  }
  return isLoopbackHost(host) ? null : `${host}:${port}`;
}

function record(target) {
  const message =
    `no-network-guard: blocked outbound connection to ${target} ` +
    `(pid ${process.pid}: ${process.argv.slice(1).join(' ')}). ` +
    'Point the test at a loopback mock server, or set ' +
    'DEEPL_TEST_ALLOW_NETWORK=1 for a deliberately live test.';
  process.stderr.write(`${message}\n`);

  const dir = process.env.DEEPL_TEST_NETWORK_VIOLATIONS_DIR;
  if (dir) {
    const file = path.join(dir, `${process.env.JEST_WORKER_ID || 'main'}.jsonl`);
    fs.appendFileSync(
      file,
      JSON.stringify({
        target,
        pid: process.pid,
        argv: process.argv.slice(1),
      }) + '\n'
    );
  }
  return message;
}

if (process.env.DEEPL_TEST_ALLOW_NETWORK !== '1' && !process[INSTALLED]) {
  process[INSTALLED] = true;
  const originalConnect = net.Socket.prototype.connect;

  net.Socket.prototype.connect = function guardedConnect(...args) {
    const target = blockedTarget(args);
    if (target === null) {
      return originalConnect.apply(this, args);
    }

    const error = new Error(record(target));
    error.code = 'ERR_TEST_NETWORK_BLOCKED';
    process.nextTick(() => this.destroy(error));
    return this;
  };
}
