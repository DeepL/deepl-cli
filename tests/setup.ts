import * as fs from 'fs';
import * as path from 'path';
import nock from 'nock';
import requireBuild from './require-build';

// Bound now, so a test that spies on fs cannot change what the check reads.
const { existsSync, readFileSync } = fs;

const violationsFile = process.env['DEEPL_TEST_NETWORK_VIOLATIONS_DIR']
  ? path.join(
      process.env['DEEPL_TEST_NETWORK_VIOLATIONS_DIR'],
      `${process.env['JEST_WORKER_ID'] ?? 'main'}.jsonl`
    )
  : undefined;

function readViolations(): string {
  return violationsFile && existsSync(violationsFile)
    ? readFileSync(violationsFile, 'utf-8')
    : '';
}

// This file is evaluated once per test file; earlier files' records are theirs.
let violationsSeen = readViolations().length;

/**
 * Fails the current test when a process it spawned tried to leave loopback
 * (see tests/helpers/no-network-guard.cjs), however the test treats the
 * resulting CLI failure.
 */
function assertNoNetworkViolations(): void {
  const content = readViolations();
  const fresh = content.slice(violationsSeen).trim();
  violationsSeen = content.length;
  if (fresh) {
    throw new Error(
      `A spawned process tried to reach a non-loopback host:\n  ${fresh.split('\n').join('\n  ')}`
    );
  }
}

beforeAll(() => {
  requireBuild();

  if (!nock.isActive()) {
    nock.activate();
  }
  nock.disableNetConnect();
});

afterEach(assertNoNetworkViolations);

afterEach(() => {
  // Assert every interceptor we registered actually fired. An unasserted
  // mock (nock scope registered but never hit by the SUT) is a silent
  // test gap — the test passes but isn't proving what it claims. Capture
  // before cleanup so the message is intact for Jest's diff output.
  const pending = nock.pendingMocks();
  nock.abortPendingRequests();
  nock.cleanAll();
  if (pending.length > 0) {
    // Negative-path tests that intentionally register non-firing interceptors
    // (e.g., to confirm a cache-hit path skips the network) can opt out by
    // calling `nock.cleanAll()` from their own afterEach before this hook runs.
    throw new Error(
      `nock had ${pending.length} unasserted pending interceptor(s) at end of test:\n  ${pending.join('\n  ')}`
    );
  }
});

afterAll(() => {
  nock.cleanAll();
  nock.enableNetConnect();
  nock.restore();
});
