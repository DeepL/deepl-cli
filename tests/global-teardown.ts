import { recordedNetworkViolations } from './hermetic-deepl';

/**
 * Fails the run on a refused connection that no test's afterEach saw, such as
 * one from a process still running when its test finished.
 */
export default function globalTeardown(): void {
  const violations = recordedNetworkViolations();
  if (violations) {
    throw new Error(
      `Processes the suite spawned tried to reach a non-loopback host:\n  ${violations.split('\n').join('\n  ')}`
    );
  }
}
