/**
 * Integration tests for the watch loop guard with a symlinked ancestor.
 *
 * The guard exists so a file the CLI writes into a watched directory does not
 * re-trigger the watcher. A file can be reported through a symlinked ancestor
 * of the output directory, so the guard has to recognise it by its real path.
 * Real files, real symlinks and a real write path; only the translation call
 * is stubbed. The plain filename and output-directory rules are covered by the
 * unit tests in tests/unit/services/watch.test.ts.
 *
 * No assertion depends on a fixed sleep. A positive assertion waits for the
 * output file and the onTranslate callback. A negative one relies on
 * handleFileChange running its filters synchronously: a path the guard lets
 * through reaches onChange before handleFileChange returns, so onChange not
 * being called means no translation was scheduled.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

jest.mock('p-limit', () => ({
  __esModule: true,
  default: (_concurrency: number) => {
    return (fn: () => Promise<unknown>) => fn();
  },
}));

import { WatchService } from '../../src/services/watch.js';
import { FileTranslationService } from '../../src/services/file-translation.js';
import { TranslationService } from '../../src/services/translation.js';
import { Logger } from '../../src/utils/logger.js';
import { createMockTranslationService } from '../helpers/mock-factories';

const DEBOUNCE_MS = 20;
const WAIT_TIMEOUT_MS = 8000;
const POLL_MS = 10;

async function waitFor(
  condition: () => boolean,
  description: string
): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (!condition()) {
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out after ${WAIT_TIMEOUT_MS}ms waiting for ${description}`
      );
    }
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_MS));
  }
}

const readIfExists = (filePath: string): string | undefined =>
  fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8') : undefined;

describe('Watch output-file guard integration', () => {
  let tmpDir: string;
  let watchService: WatchService;
  let translationService: jest.Mocked<TranslationService>;
  let warnings: string[];
  let onChange: jest.Mock;
  let onTranslate: jest.Mock;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepl-watch-guard-'));
    warnings = [];
    jest.spyOn(Logger, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.join(' '));
    });
    onChange = jest.fn();
    onTranslate = jest.fn();
    translationService = createMockTranslationService();
    translationService.translate.mockImplementation(async (text: string) => ({
      text: `es:${text}`,
      detectedSourceLang: 'en',
      targetLang: 'es',
      billedCharacters: text.length,
    }));
    watchService = new WatchService(
      new FileTranslationService(translationService),
      { debounceMs: DEBOUNCE_MS }
    );
  });

  afterEach(async () => {
    await watchService.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // The output directory is deliberately outside the watched directory, so
  // every handleFileChange call is the test's own and no chokidar event can
  // add one.
  const symlinkedOutputLayout = (): {
    src: string;
    out: string;
    link: string;
  } => {
    const realDir = fs.realpathSync(tmpDir);
    const src = path.join(realDir, 'src');
    const out = path.join(realDir, 'out');
    fs.mkdirSync(src);
    fs.mkdirSync(out);
    const link = path.join(realDir, 'link');
    fs.symlinkSync(out, link);
    return { src, out, link };
  };

  it('stays silent about a file it wrote that is reported through a symlinked ancestor', async () => {
    const { src, out, link } = symlinkedOutputLayout();
    const source = path.join(src, 'doc.md');
    const output = path.join(out, 'doc.es.md');
    fs.writeFileSync(source, 'Hello\n');

    watchService.watch(src, {
      targetLangs: ['es'],
      outputDir: out,
      onChange,
      onTranslate,
    });
    watchService.handleFileChange(source);

    // onTranslate runs after the service has recorded the output as its own.
    await waitFor(
      () => onTranslate.mock.calls.length === 1,
      'the source file to be translated'
    );
    expect(readIfExists(output)).toBe('es:Hello\n');
    expect(onChange).toHaveBeenCalledTimes(1);

    // The same output file, spelled the way a session whose output directory is
    // reached through a symlink sees it.
    watchService.handleFileChange(path.join(link, 'doc.es.md'));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(translationService.translate).toHaveBeenCalledTimes(1);
    expect(warnings).toEqual([]);
  });

  it('still says once why it skips a user file reached through a symlinked ancestor', () => {
    const { src, out, link } = symlinkedOutputLayout();
    fs.writeFileSync(path.join(out, 'pricing.es.md'), 'Precios\n');

    watchService.watch(src, {
      targetLangs: ['es'],
      outputDir: out,
      onChange,
      onTranslate,
    });
    watchService.handleFileChange(path.join(link, 'pricing.es.md'));
    watchService.handleFileChange(path.join(out, 'pricing.es.md'));

    expect(onChange).not.toHaveBeenCalled();
    expect(translationService.translate).not.toHaveBeenCalled();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('pricing.es.md');
  });
});
