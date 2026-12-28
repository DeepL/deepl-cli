/**
 * Tests for Watch Service
 */

import * as fs from 'fs';
import { canonicalPathKey } from '../../../src/utils/paths';
import * as path from 'path';
import * as os from 'os';
import * as chokidar from 'chokidar';
import pLimit from 'p-limit';
import { WatchService } from '../../../src/services/watch';
import { FileTranslationService } from '../../../src/services/file-translation';
import { Logger } from '../../../src/utils/logger';
import { createMockFileTranslationService } from '../../helpers/mock-factories';

// Mock chokidar
jest.mock('chokidar');

// Mock p-limit
jest.mock('p-limit');

const mockPLimit = pLimit as jest.MockedFunction<typeof pLimit>;

// Mock FileTranslationService
jest.mock('../../../src/services/file-translation');

const mockWatcher = {
  on: jest.fn().mockReturnThis(),
  close: jest.fn().mockResolvedValue(undefined),
  getWatched: jest.fn().mockReturnValue({}),
};

const getWatcherHandler = (event: string): ((...args: unknown[]) => void) =>
  mockWatcher.on.mock.calls.find((call) => call[0] === event)?.[1];

const flushPromises = () =>
  new Promise<void>((resolve) => process.nextTick(resolve));

describe('WatchService', () => {
  let watchService: WatchService;
  let mockFileTranslationService: jest.Mocked<FileTranslationService>;
  let testDir: string;

  beforeEach(() => {
    // Reset mocks
    jest.clearAllMocks();
    mockWatcher.on.mockReturnThis();
    mockWatcher.getWatched.mockReturnValue({});

    // Mock p-limit to execute tasks immediately
    (mockPLimit as any).mockImplementation((_concurrency: number) => {
      return (fn: () => Promise<any>) => fn();
    });

    // Mock chokidar.watch to return our mockWatcher
    (chokidar.watch as jest.Mock).mockImplementation(() => mockWatcher);

    // Create temporary test directory
    testDir = path.join(os.tmpdir(), `deepl-watch-test-${Date.now()}`);
    fs.mkdirSync(testDir, { recursive: true });

    mockFileTranslationService = createMockFileTranslationService({
      getSupportedFileTypes: jest.fn().mockReturnValue(['.txt', '.md']),
      isSupportedFile: jest.fn((filePath: string) => {
        const ext = path.extname(filePath).toLowerCase();
        return ['.txt', '.md'].includes(ext);
      }),
    });

    watchService = new WatchService(mockFileTranslationService);
  });

  afterEach(() => {
    jest.useRealTimers();

    // Cleanup test directory
    if (fs.existsSync(testDir)) {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  describe('initialization', () => {
    it('should create a WatchService instance', () => {
      expect(watchService).toBeInstanceOf(WatchService);
    });

    it('should accept custom options', () => {
      const service = new WatchService(mockFileTranslationService, {
        debounceMs: 1000,
        pattern: '*.md',
      });
      expect(service).toBeInstanceOf(WatchService);
    });

    it('should store debounceMs and use it for timers', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: 1000,
      });

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      service.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      });

      service.handleFileChange(testFile);

      // At 500ms, translation should NOT have happened yet (debounce is 1000)
      jest.advanceTimersByTime(500);
      await flushPromises();
      expect(mockFileTranslationService.translateFile).not.toHaveBeenCalled();

      // At 1000ms, translation should fire
      jest.advanceTimersByTime(500);
      await flushPromises();
      expect(mockFileTranslationService.translateFile).toHaveBeenCalledTimes(1);
    });

    it('should store pattern and pass it to chokidar ignored function', () => {
      const service = new WatchService(mockFileTranslationService, {
        pattern: '*.md',
      });

      service.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      });

      const watchCall = (chokidar.watch as jest.Mock).mock.calls[0];
      expect(watchCall[1]).toHaveProperty('ignored');
      expect(typeof watchCall[1].ignored).toBe('function');

      const ignored = watchCall[1].ignored;
      expect(ignored('/path/to/file.txt')).toBe(true);
      expect(ignored('/path/to/file.md')).toBe(false);
    });
  });

  describe('watch()', () => {
    it('should start watching a directory', async () => {
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await watchService.watch(testDir, options);

      expect(watchService.isWatching()).toBe(true);
      expect(chokidar.watch).toHaveBeenCalledWith(
        testDir,
        expect.objectContaining({
          persistent: true,
          ignoreInitial: true,
        })
      );
    });

    it('should watch a single file', async () => {
      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await watchService.watch(testFile, options);

      expect(watchService.isWatching()).toBe(true);
      expect(chokidar.watch).toHaveBeenCalledWith(testFile, expect.any(Object));
    });

    it('should throw error for non-existent path', () => {
      const nonExistent = path.join(testDir, 'nonexistent');

      expect(() => {
        watchService.watch(nonExistent, {
          targetLangs: ['es'],
          outputDir: testDir,
        });
      }).toThrow('not found');
    });

    it('should apply glob pattern filter', async () => {
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        pattern: '*.md',
      };

      await watchService.watch(testDir, options);

      expect(watchService.isWatching()).toBe(true);
      const watchCall = (chokidar.watch as jest.Mock).mock.calls[0];
      expect(watchCall[1]).toHaveProperty('ignored');
      expect(typeof watchCall[1].ignored).toBe('function');
    });

    it('should respect debounce option', async () => {
      const service = new WatchService(mockFileTranslationService, {
        debounceMs: 100,
      });

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await service.watch(testDir, options);

      expect(service.isWatching()).toBe(true);
    });
  });

  describe('file change handling', () => {
    it('should translate file on change event', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await watchService.watch(testDir, options);

      // Simulate file change
      watchService.handleFileChange(testFile);

      // Advance past debounce timer and flush async callbacks
      jest.advanceTimersByTime(350);
      await flushPromises();

      expect(mockFileTranslationService.translateFile).toHaveBeenCalled();
    });

    it('should debounce rapid file changes', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: 500,
      });

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await service.watch(testDir, options);

      // Simulate multiple rapid changes
      service.handleFileChange(testFile);
      service.handleFileChange(testFile);
      service.handleFileChange(testFile);

      // Fast-forward time
      jest.advanceTimersByTime(500);
      await flushPromises();

      // Should only translate once due to debouncing
      expect(mockFileTranslationService.translateFile).toHaveBeenCalledTimes(1);
    });

    it('should skip unsupported file types', async () => {
      const testFile = path.join(testDir, 'test.pdf');
      fs.writeFileSync(testFile, 'content');

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await watchService.watch(testDir, options);
      await watchService.handleFileChange(testFile);

      expect(mockFileTranslationService.translateFile).not.toHaveBeenCalled();
    });

    it('should handle translation errors gracefully', async () => {
      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockRejectedValue(
        new Error('Translation failed')
      );

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      watchService.watch(testDir, options);

      // Should not throw, just log error (it's synchronous but schedules async work)
      expect(() => watchService.handleFileChange(testFile)).not.toThrow();
    });

    it('should translate to multiple target languages', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFileToMultiple.mockResolvedValue([
        { targetLang: 'es', text: 'Hola', outputPath: '/out/test.es.txt' },
        { targetLang: 'fr', text: 'Bonjour', outputPath: '/out/test.fr.txt' },
      ]);

      const options = {
        targetLangs: ['es' as const, 'fr' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      // Advance past debounce timer and flush async callbacks
      jest.advanceTimersByTime(350);
      await flushPromises();

      expect(
        mockFileTranslationService.translateFileToMultiple
      ).toHaveBeenCalled();
    });
  });

  describe('stop()', () => {
    it('should stop watching', async () => {
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await watchService.watch(testDir, options);
      expect(watchService.isWatching()).toBe(true);

      await watchService.stop();
      expect(watchService.isWatching()).toBe(false);
    });

    it('should set isWatching to false before closing watcher', async () => {
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await watchService.watch(testDir, options);
      expect(watchService.isWatching()).toBe(true);

      // Make watcher.close() verify isWatching is already false when called
      let isWatchingDuringClose: boolean | undefined;
      mockWatcher.close.mockImplementation(async () => {
        isWatchingDuringClose = watchService.isWatching();
      });

      await watchService.stop();

      expect(watchService.isWatching()).toBe(false);
      expect(isWatchingDuringClose).toBe(false);
    });

    it('should not error when stopping without watching', async () => {
      await expect(watchService.stop()).resolves.not.toThrow();
    });

    it('should cancel pending translations on stop', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: 500,
      });

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await service.watch(testDir, options);
      service.handleFileChange(testFile);

      // Stop before debounce completes
      await service.stop();

      jest.advanceTimersByTime(500);
      await flushPromises();

      // Translation should not occur
      expect(mockFileTranslationService.translateFile).not.toHaveBeenCalled();
    });
  });

  describe('event callbacks', () => {
    it('should call onChange callback when file changes', async () => {
      const onChange = jest.fn();
      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onChange,
      };

      await watchService.watch(testDir, options);
      await watchService.handleFileChange(testFile);

      expect(onChange).toHaveBeenCalledWith(
        expect.stringContaining('test.txt')
      );
    });

    it('should call onTranslate callback after translation', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const onTranslate = jest.fn();
      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onTranslate,
      };

      await watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      // Advance past debounce timer and flush async callbacks
      jest.advanceTimersByTime(350);
      await flushPromises();

      expect(onTranslate).toHaveBeenCalledWith(
        expect.stringContaining('test.txt'),
        expect.any(Object)
      );
    });

    it('should call onError callback on translation failure', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      // Suppress expected console.error
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();

      const onError = jest.fn();
      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockRejectedValue(
        new Error('Translation failed')
      );

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onError,
      };

      await watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      // Advance past debounce timer and flush async callbacks
      jest.advanceTimersByTime(350);
      await flushPromises();

      expect(onError).toHaveBeenCalledWith(
        expect.stringContaining('test.txt'),
        expect.any(Error)
      );

      // Restore console.error
      consoleErrorSpy.mockRestore();
    });
  });

  describe('getStats()', () => {
    it('should return watch statistics', async () => {
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await watchService.watch(testDir, options);

      const stats = watchService.getStats();

      expect(stats).toHaveProperty('isWatching');
      expect(stats).toHaveProperty('filesWatched');
      expect(stats).toHaveProperty('translationsCount');
      expect(stats).toHaveProperty('errorsCount');
    });

    it('should increment translation count after successful translation', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      // Advance past debounce timer and flush async callbacks
      jest.advanceTimersByTime(350);
      await flushPromises();

      const stats = watchService.getStats();
      expect(stats.translationsCount).toBeGreaterThan(0);
    });

    it('should increment error count after failed translation', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      // Suppress expected console.error
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockRejectedValue(
        new Error('Translation failed')
      );

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      // Advance past debounce timer and flush async callbacks
      jest.advanceTimersByTime(350);
      await flushPromises();

      const stats = watchService.getStats();
      expect(stats.errorsCount).toBeGreaterThan(0);

      consoleErrorSpy.mockRestore();
    });
  });

  describe('filesWatched tracking', () => {
    const watchOptions = () => ({
      targetLangs: ['es' as const],
      outputDir: path.join(testDir, 'output'),
    });

    it('should report 0 filesWatched before the ready event fires', () => {
      watchService.watch(testDir, watchOptions());

      expect(watchService.getStats().filesWatched).toBe(0);
    });

    it('should seed filesWatched from getWatched() on ready, counting files only', () => {
      const subDir = path.join(testDir, 'sub');
      mockWatcher.getWatched.mockReturnValue({
        [path.dirname(testDir)]: [path.basename(testDir)],
        [testDir]: ['a.txt', 'b.md', 'sub'],
        [subDir]: ['c.txt'],
        [path.join(testDir, 'empty')]: [],
      });

      watchService.watch(testDir, watchOptions());
      getWatcherHandler('ready')();

      expect(watchService.getStats().filesWatched).toBe(3);
    });

    it('should call onReady callback after seeding filesWatched', () => {
      mockWatcher.getWatched.mockReturnValue({
        [testDir]: ['a.txt'],
      });

      let filesWatchedAtReady: number | undefined;
      watchService.watch(testDir, {
        ...watchOptions(),
        onReady: () => {
          filesWatchedAtReady = watchService.getStats().filesWatched;
        },
      });
      getWatcherHandler('ready')();

      expect(filesWatchedAtReady).toBe(1);
    });

    it('should increment filesWatched on add, even for unsupported file types', () => {
      watchService.watch(testDir, watchOptions());
      const addHandler = getWatcherHandler('add');

      addHandler(path.join(testDir, 'new.txt'));
      addHandler(path.join(testDir, 'new.pdf'));

      expect(watchService.getStats().filesWatched).toBe(2);
    });

    it('should decrement filesWatched on unlink', () => {
      mockWatcher.getWatched.mockReturnValue({
        [testDir]: ['a.txt', 'b.txt'],
      });

      watchService.watch(testDir, watchOptions());
      getWatcherHandler('ready')();
      getWatcherHandler('unlink')(path.join(testDir, 'a.txt'));

      expect(watchService.getStats().filesWatched).toBe(1);
    });

    it('should not decrement filesWatched below zero', () => {
      watchService.watch(testDir, watchOptions());
      getWatcherHandler('unlink')(path.join(testDir, 'a.txt'));

      expect(watchService.getStats().filesWatched).toBe(0);
    });

    it('should replace pre-ready add counts with the getWatched() snapshot on ready', () => {
      mockWatcher.getWatched.mockReturnValue({
        [testDir]: ['a.txt', 'b.txt'],
      });

      watchService.watch(testDir, watchOptions());
      getWatcherHandler('add')(path.join(testDir, 'a.txt'));
      getWatcherHandler('ready')();

      expect(watchService.getStats().filesWatched).toBe(2);
    });

    it('should reset filesWatched when watch() starts again after stop()', async () => {
      mockWatcher.getWatched.mockReturnValue({
        [testDir]: ['a.txt', 'b.txt'],
      });

      watchService.watch(testDir, watchOptions());
      getWatcherHandler('ready')();
      expect(watchService.getStats().filesWatched).toBe(2);

      await watchService.stop();
      watchService.watch(testDir, watchOptions());

      expect(watchService.getStats().filesWatched).toBe(0);
    });
  });

  describe('pattern filtering', () => {
    it('should apply glob pattern with * prefix to filter by extension', async () => {
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        pattern: '*.md',
      };

      watchService.watch(testDir, options);

      // Verify chokidar.watch was called with ignored function
      const watchCall = (chokidar.watch as jest.Mock).mock.calls[0];
      expect(watchCall).toBeDefined();
      expect(watchCall[1]).toHaveProperty('ignored');
      expect(typeof watchCall[1].ignored).toBe('function');

      // Test the ignored function
      const ignored = watchCall[1].ignored;
      expect(ignored('/path/to/file.txt')).toBe(true); // Should ignore .txt
      expect(ignored('/path/to/file.md')).toBe(false); // Should not ignore .md
    });

    it('should not filter when no pattern is specified', async () => {
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      watchService.watch(testDir, options);

      const watchCall = (chokidar.watch as jest.Mock).mock.calls[0];
      expect(watchCall[1]).not.toHaveProperty('ignored');
    });

    it('should prefer watchOptions pattern over constructor pattern', async () => {
      const service = new WatchService(mockFileTranslationService, {
        pattern: '*.txt',
      });

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        pattern: '*.md',
      };

      service.watch(testDir, options);

      const watchCall = (chokidar.watch as jest.Mock).mock.calls[0];
      const ignored = watchCall[1].ignored;

      // Should use *.md from options, not *.txt from constructor
      expect(ignored('/path/to/file.md')).toBe(false);
      expect(ignored('/path/to/file.txt')).toBe(true);
    });

    it('should handle exact filename pattern (Issue #6)', async () => {
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        pattern: 'readme.md',
      };

      watchService.watch(testDir, options);

      const watchCall = (chokidar.watch as jest.Mock).mock.calls[0];
      const ignored = watchCall[1].ignored;

      // Should only match readme.md
      expect(ignored('/path/to/readme.md')).toBe(false); // Should NOT ignore readme.md
      expect(ignored('/path/to/README.md')).toBe(true); // Should ignore README.md (case sensitive)
      expect(ignored('/path/to/other.md')).toBe(true); // Should ignore other.md
    });

    it('should handle prefix wildcard pattern (Issue #6)', async () => {
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        pattern: 'test*',
      };

      watchService.watch(testDir, options);

      const watchCall = (chokidar.watch as jest.Mock).mock.calls[0];
      const ignored = watchCall[1].ignored;

      // Should match files starting with "test"
      expect(ignored('/path/to/test.txt')).toBe(false); // Should NOT ignore test.txt
      expect(ignored('/path/to/test-file.md')).toBe(false); // Should NOT ignore test-file.md
      expect(ignored('/path/to/testing.js')).toBe(false); // Should NOT ignore testing.js
      expect(ignored('/path/to/mytest.txt')).toBe(true); // Should ignore mytest.txt
    });

    it('should handle complex glob patterns (Issue #6)', async () => {
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        pattern: '*.{md,txt}',
      };

      watchService.watch(testDir, options);

      const watchCall = (chokidar.watch as jest.Mock).mock.calls[0];
      const ignored = watchCall[1].ignored;

      // Should match .md or .txt files
      expect(ignored('/path/to/file.md')).toBe(false); // Should NOT ignore .md
      expect(ignored('/path/to/file.txt')).toBe(false); // Should NOT ignore .txt
      expect(ignored('/path/to/file.js')).toBe(true); // Should ignore .js
    });

    it('should handle case-insensitive patterns (Issue #6)', async () => {
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        pattern: 'README.md',
      };

      watchService.watch(testDir, options);

      const watchCall = (chokidar.watch as jest.Mock).mock.calls[0];
      const ignored = watchCall[1].ignored;

      // Should match README.md exactly (case-sensitive by default)
      expect(ignored('/path/to/README.md')).toBe(false); // Should NOT ignore README.md
      expect(ignored('/path/to/readme.md')).toBe(true); // Should ignore readme.md
    });
  });

  describe('translation options passthrough', () => {
    it('should pass sourceLang to translation service', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        sourceLang: 'en' as const,
      };

      await watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      // Advance past debounce timer and flush async callbacks
      jest.advanceTimersByTime(350);
      await flushPromises();

      expect(mockFileTranslationService.translateFile).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.objectContaining({ sourceLang: 'en' }),
        expect.any(Object)
      );
    });

    it('should pass formality to translation service', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        formality: 'more' as const,
      };

      await watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      // Advance past debounce timer and flush async callbacks
      jest.advanceTimersByTime(350);
      await flushPromises();

      expect(mockFileTranslationService.translateFile).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.objectContaining({ formality: 'more' }),
        expect.any(Object)
      );
    });

    it('should call onTranslate callback for multiple languages', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const onTranslate = jest.fn();
      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFileToMultiple.mockResolvedValue([
        { targetLang: 'es', text: 'Hola', outputPath: '/out/test.es.txt' },
        { targetLang: 'fr', text: 'Bonjour', outputPath: '/out/test.fr.txt' },
      ]);

      const options = {
        targetLangs: ['es' as const, 'fr' as const],
        outputDir: path.join(testDir, 'output'),
        onTranslate,
      };

      await watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      // Advance past debounce timer and flush async callbacks
      jest.advanceTimersByTime(350);
      await flushPromises();

      expect(onTranslate).toHaveBeenCalledWith(
        expect.stringContaining('test.txt'),
        expect.arrayContaining([
          expect.objectContaining({ targetLang: 'es' }),
          expect.objectContaining({ targetLang: 'fr' }),
        ])
      );
    });
  });

  describe('error handling', () => {
    it('should handle errors in change event handler', async () => {
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();

      // Create a service where handleFileChange will throw
      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      watchService.watch(testDir, options);

      // Get the 'change' event handler
      const changeHandler = mockWatcher.on.mock.calls.find(
        (call) => call[0] === 'change'
      )?.[1];

      expect(changeHandler).toBeDefined();

      // Mock handleFileChange to throw an error
      jest.spyOn(watchService, 'handleFileChange').mockImplementation(() => {
        throw new Error('Handler error');
      });

      // Should not throw, just log error
      expect(() => changeHandler(testFile)).not.toThrow();
      expect(consoleErrorSpy).toHaveBeenCalled();

      consoleErrorSpy.mockRestore();
    });

    it('should handle errors in add event handler', async () => {
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      watchService.watch(testDir, options);

      // Get the 'add' event handler
      const addHandler = mockWatcher.on.mock.calls.find(
        (call) => call[0] === 'add'
      )?.[1];

      expect(addHandler).toBeDefined();

      // Mock handleFileChange to throw an error
      jest.spyOn(watchService, 'handleFileChange').mockImplementation(() => {
        throw new Error('Handler error');
      });

      // Should not throw, just log error
      expect(() => addHandler(testFile)).not.toThrow();
      expect(consoleErrorSpy).toHaveBeenCalled();

      consoleErrorSpy.mockRestore();
    });

    it('should throw error when handleFileChange called before watch starts', () => {
      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      // Don't start watch, just call handleFileChange
      expect(() => watchService.handleFileChange(testFile)).toThrow(
        'Watch not started'
      );
    });
  });

  describe('stagedFiles filtering', () => {
    // The staged set holds the same comparison keys the watcher computes for an
    // incoming change, so it is built with the same function rather than a
    // hand-rolled copy of it — a copy is exactly what let a change to the key
    // format go unnoticed here.
    const stagedEntry = (filePath: string): string =>
      canonicalPathKey(filePath);

    it('should skip files not in stagedFiles set', async () => {
      const testFile = path.join(testDir, 'unstaged.txt');
      fs.writeFileSync(testFile, 'Hello');

      const onChange = jest.fn();
      const stagedService = new WatchService(mockFileTranslationService, {
        stagedFiles: new Set([path.resolve(path.join(testDir, 'staged.txt'))]),
      });

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onChange,
      };

      stagedService.watch(testDir, options);
      stagedService.handleFileChange(testFile);

      expect(onChange).not.toHaveBeenCalled();
    });

    it('should process files that are in stagedFiles set', async () => {
      const testFile = path.join(testDir, 'staged.txt');
      fs.writeFileSync(testFile, 'Hello');

      const stagedService = new WatchService(mockFileTranslationService, {
        stagedFiles: new Set([stagedEntry(testFile)]),
      });

      const onChange = jest.fn();
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onChange,
      };

      stagedService.watch(testDir, options);
      stagedService.handleFileChange(testFile);

      expect(onChange).toHaveBeenCalledWith(testFile);
    });

    it('should combine stagedFiles filtering with pattern filtering', async () => {
      const testFile = path.join(testDir, 'staged.txt');
      fs.writeFileSync(testFile, 'Hello');

      // File is staged but doesn't match pattern *.md
      const stagedService = new WatchService(mockFileTranslationService, {
        stagedFiles: new Set([stagedEntry(testFile)]),
        pattern: '*.md',
      });

      const onChange = jest.fn();
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onChange,
      };

      stagedService.watch(testDir, options);
      stagedService.handleFileChange(testFile);

      // The file is filtered by isSupportedFile (it's .txt, which is supported)
      // but chokidar's ignored function would have already filtered by pattern
      // In handleFileChange, stagedFiles check happens after isSupportedFile
      expect(onChange).toHaveBeenCalledWith(testFile);
    });

    it('should process a staged file whose path reaches it through a symlinked ancestor', () => {
      // git names its files under the repository's real path; chokidar reports
      // whatever spelling the session was started with.
      const realDir = fs.realpathSync(testDir);
      const workDir = path.join(realDir, 'work');
      fs.mkdirSync(workDir);
      const linkDir = path.join(realDir, 'link');
      fs.symlinkSync(workDir, linkDir);
      fs.writeFileSync(path.join(workDir, 'staged.txt'), 'Hello');

      const stagedService = new WatchService(mockFileTranslationService, {
        stagedFiles: new Set([stagedEntry(path.join(workDir, 'staged.txt'))]),
      });

      const onChange = jest.fn();
      const watchedFile = path.join(linkDir, 'staged.txt');
      stagedService.watch(linkDir, {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onChange,
      });
      stagedService.handleFileChange(watchedFile);

      expect(onChange).toHaveBeenCalledWith(watchedFile);
    });

    it('should still skip an unstaged file reached through a symlinked ancestor', () => {
      const realDir = fs.realpathSync(testDir);
      const workDir = path.join(realDir, 'work');
      fs.mkdirSync(workDir);
      const linkDir = path.join(realDir, 'link');
      fs.symlinkSync(workDir, linkDir);
      fs.writeFileSync(path.join(workDir, 'unstaged.txt'), 'Hello');

      const stagedService = new WatchService(mockFileTranslationService, {
        stagedFiles: new Set([stagedEntry(path.join(workDir, 'staged.txt'))]),
      });

      const onChange = jest.fn();
      stagedService.watch(linkDir, {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onChange,
      });
      stagedService.handleFileChange(path.join(linkDir, 'unstaged.txt'));

      expect(onChange).not.toHaveBeenCalled();
    });

    it('should process a staged file that is itself a symlink to a file outside the tree', () => {
      // git stages the link, not its target, so the comparison must leave the
      // final path component alone.
      const realDir = fs.realpathSync(testDir);
      const workDir = path.join(realDir, 'work');
      fs.mkdirSync(workDir);
      const outside = path.join(realDir, 'outside.txt');
      fs.writeFileSync(outside, 'Hello');
      const linkedFile = path.join(workDir, 'linked.txt');
      fs.symlinkSync(outside, linkedFile);

      const stagedService = new WatchService(mockFileTranslationService, {
        stagedFiles: new Set([stagedEntry(linkedFile)]),
      });

      const onChange = jest.fn();
      stagedService.watch(workDir, {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onChange,
      });
      stagedService.handleFileChange(linkedFile);

      expect(onChange).toHaveBeenCalledWith(linkedFile);
    });

    it('should not filter when stagedFiles is undefined', async () => {
      const testFile = path.join(testDir, 'any.txt');
      fs.writeFileSync(testFile, 'Hello');

      const onChange = jest.fn();
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onChange,
      };

      watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      expect(onChange).toHaveBeenCalledWith(testFile);
    });
  });

  describe('atomic-write temp files', () => {
    it('says nothing about the temp file it is writing through', () => {
      const warnSpy = jest.spyOn(Logger, 'warn').mockImplementation(() => {});
      const outputDir = path.join(testDir, 'output');
      fs.mkdirSync(outputDir, { recursive: true });

      const onChange = jest.fn();
      watchService.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir,
        onChange,
      });
      // The shape atomicWriteFile writes through: <target>.tmp.<pid>.<rand>
      watchService.handleFileChange(
        path.join(outputDir, 'doc.es.md.tmp.4242.a1b2c3')
      );

      expect(warnSpy).not.toHaveBeenCalled();
      expect(onChange).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    it('still says why it skips a real output-looking file', () => {
      const warnSpy = jest.spyOn(Logger, 'warn').mockImplementation(() => {});
      const outputDir = path.join(testDir, 'output');
      fs.mkdirSync(outputDir, { recursive: true });

      watchService.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir,
      });
      watchService.handleFileChange(path.join(outputDir, 'doc.es.md'));

      expect(warnSpy).toHaveBeenCalledTimes(1);
      warnSpy.mockRestore();
    });
  });

  describe('translated output file filtering', () => {
    it('should ignore files that match translated output pattern (e.g. test.es.txt)', async () => {
      const testFile = path.join(testDir, 'test.es.txt');
      fs.writeFileSync(testFile, 'Hola');

      const onChange = jest.fn();
      const options = {
        targetLangs: ['es' as const],
        outputDir: testDir,
        onChange,
      };

      watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      expect(onChange).not.toHaveBeenCalled();
    });

    it('should ignore chained translated files (e.g. test.es.es.txt)', async () => {
      const testFile = path.join(testDir, 'test.es.es.txt');
      fs.writeFileSync(testFile, 'Hola');

      const onChange = jest.fn();
      const options = {
        targetLangs: ['es' as const],
        outputDir: testDir,
        onChange,
      };

      watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      expect(onChange).not.toHaveBeenCalled();
    });

    it('should ignore output files for any configured target language', async () => {
      const testFileEs = path.join(testDir, 'readme.es.md');
      const testFileFr = path.join(testDir, 'readme.fr.md');
      const testFileDe = path.join(testDir, 'readme.de.md');
      fs.writeFileSync(testFileEs, 'Hola');
      fs.writeFileSync(testFileFr, 'Bonjour');
      fs.writeFileSync(testFileDe, 'Hallo');

      const onChange = jest.fn();
      const options = {
        targetLangs: ['es' as const, 'fr' as const, 'de' as const],
        outputDir: testDir,
        onChange,
      };

      watchService.watch(testDir, options);
      watchService.handleFileChange(testFileEs);
      watchService.handleFileChange(testFileFr);
      watchService.handleFileChange(testFileDe);

      expect(onChange).not.toHaveBeenCalled();
    });

    it('should ignore output files with regional variant codes (e.g. test.en-us.txt)', async () => {
      const testFile = path.join(testDir, 'test.en-us.txt');
      fs.writeFileSync(testFile, 'Hello');

      const onChange = jest.fn();
      const options = {
        targetLangs: ['en-us' as const],
        outputDir: testDir,
        onChange,
      };

      watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      expect(onChange).not.toHaveBeenCalled();
    });

    it('should still translate normal source files', async () => {
      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      const onChange = jest.fn();
      const options = {
        targetLangs: ['es' as const],
        outputDir: testDir,
        onChange,
      };

      watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      expect(onChange).toHaveBeenCalledWith(testFile);
    });

    it('should not filter files where lang-like segment is not a target language', async () => {
      // "test.config.txt" has "config" which looks like a segment but is not a lang code
      const testFile = path.join(testDir, 'test.config.txt');
      fs.writeFileSync(testFile, 'Hello');

      const onChange = jest.fn();
      const options = {
        targetLangs: ['es' as const],
        outputDir: testDir,
        onChange,
      };

      watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      expect(onChange).toHaveBeenCalledWith(testFile);
    });

    it('should translate a source file named like an output file when it is outside the output directory', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });
      const warn = jest.spyOn(Logger, 'warn').mockImplementation(() => {});
      const testFile = path.join(testDir, 'pricing.es.md');
      const outputDir = path.join(testDir, 'output');
      fs.writeFileSync(testFile, 'Precios');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const onChange = jest.fn();
      watchService.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir,
        onChange,
      });
      watchService.handleFileChange(testFile);

      expect(onChange).toHaveBeenCalledWith(testFile);

      jest.advanceTimersByTime(300);
      await flushPromises();

      expect(mockFileTranslationService.translateFile).toHaveBeenCalledTimes(1);
      expect(mockFileTranslationService.translateFile).toHaveBeenCalledWith(
        testFile,
        path.join(outputDir, 'pricing.es.es.md'),
        expect.objectContaining({ targetLang: 'es' }),
        expect.anything()
      );
      expect(warn).not.toHaveBeenCalled();
    });

    it('should still ignore an output-named file inside the output directory', async () => {
      const outputDir = path.join(testDir, 'output');
      fs.mkdirSync(outputDir, { recursive: true });
      const testFile = path.join(outputDir, 'pricing.es.md');
      fs.writeFileSync(testFile, 'Precios');

      const onChange = jest.fn();
      watchService.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir,
        onChange,
      });
      watchService.handleFileChange(testFile);

      expect(onChange).not.toHaveBeenCalled();
    });

    it('should warn once per file when it skips a file it did not write', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });
      const warn = jest.spyOn(Logger, 'warn').mockImplementation(() => {});
      const testFile = path.join(testDir, 'pricing.es.md');
      fs.writeFileSync(testFile, 'Precios');

      watchService.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir: testDir,
      });
      watchService.handleFileChange(testFile);
      watchService.handleFileChange(testFile);

      jest.advanceTimersByTime(300);
      await flushPromises();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]!.join(' ')).toContain('pricing.es.md');
      expect(warn.mock.calls[0]!.join(' ')).toContain('output directory');
      expect(mockFileTranslationService.translateFile).not.toHaveBeenCalled();
    });

    it('should not warn about an output file it wrote itself', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });
      const warn = jest.spyOn(Logger, 'warn').mockImplementation(() => {});
      const testFile = path.join(testDir, 'doc.md');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      watchService.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir: testDir,
      });
      watchService.handleFileChange(testFile);
      jest.advanceTimersByTime(350);
      await flushPromises();

      expect(mockFileTranslationService.translateFile).toHaveBeenCalledWith(
        testFile,
        path.join(testDir, 'doc.es.md'),
        expect.objectContaining({ targetLang: 'es' }),
        expect.anything()
      );

      watchService.handleFileChange(path.join(testDir, 'doc.es.md'));
      jest.advanceTimersByTime(350);
      await flushPromises();

      expect(mockFileTranslationService.translateFile).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalled();
    });

    it('should ignore output files case-insensitively for language codes', async () => {
      const testFile = path.join(testDir, 'test.ES.txt');
      fs.writeFileSync(testFile, 'Hola');

      const onChange = jest.fn();
      const options = {
        targetLangs: ['es' as const],
        outputDir: testDir,
        onChange,
      };

      watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      expect(onChange).not.toHaveBeenCalled();
    });
  });

  describe('race condition handling (Issue #1)', () => {
    it('should not execute timer callback if watch is stopped after timer is scheduled', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: 500,
      });

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await service.watch(testDir, options);

      // Schedule timer (file change event)
      service.handleFileChange(testFile);

      // Stop immediately (before timer fires)
      await service.stop();

      // Now advance time (timer callback should be cancelled or should check watch state)
      jest.advanceTimersByTime(500);
      await flushPromises();

      // Translation should NOT occur because watch was stopped
      expect(mockFileTranslationService.translateFile).not.toHaveBeenCalled();
    });

    it('should not schedule new timers if watch is stopped', async () => {
      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await watchService.watch(testDir, options);
      await watchService.stop();

      // Try to trigger file change after stop
      // Should not throw, but also should not schedule translation
      expect(() => watchService.handleFileChange(testFile)).toThrow(
        'Watch not started'
      );
    });

    it('should handle rapid start/stop cycles without orphaned timers', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: 300,
      });

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      // Rapid start/stop cycles
      await service.watch(testDir, options);
      service.handleFileChange(testFile);
      await service.stop();

      await service.watch(testDir, options);
      service.handleFileChange(testFile);
      await service.stop();

      await service.watch(testDir, options);
      service.handleFileChange(testFile);
      await service.stop();

      // Fast-forward all timers
      jest.advanceTimersByTime(1000);
      await flushPromises();

      // No translations should occur (all timers cancelled on stop)
      expect(mockFileTranslationService.translateFile).not.toHaveBeenCalled();
    });

    it('should check watch state inside timer callback to prevent race condition', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: 500,
      });

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await service.watch(testDir, options);
      service.handleFileChange(testFile);

      // Fast-forward to just before timer fires
      jest.advanceTimersByTime(499);

      // Stop now (timer is about to fire in 1ms)
      await service.stop();

      // Fire the timer (it's already in the event loop queue)
      jest.advanceTimersByTime(1);
      await flushPromises();

      // Translation should NOT occur - the timer callback should check watch state
      expect(mockFileTranslationService.translateFile).not.toHaveBeenCalled();
    });

    it('should not throw errors if timer callback executes after stop', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: 300,
      });

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await service.watch(testDir, options);
      service.handleFileChange(testFile);
      await service.stop();

      // Should not throw when timer fires after stop
      expect(() => {
        jest.advanceTimersByTime(300);
      }).not.toThrow();
    });
  });

  describe('cleanup and teardown', () => {
    it('should clear all pending debounce timers on stop with multiple files', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: 500,
      });

      const testFile1 = path.join(testDir, 'file1.txt');
      const testFile2 = path.join(testDir, 'file2.txt');
      const testFile3 = path.join(testDir, 'file3.md');
      fs.writeFileSync(testFile1, 'Hello 1');
      fs.writeFileSync(testFile2, 'Hello 2');
      fs.writeFileSync(testFile3, 'Hello 3');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await service.watch(testDir, options);

      // Schedule multiple file changes
      service.handleFileChange(testFile1);
      service.handleFileChange(testFile2);
      service.handleFileChange(testFile3);

      // Stop before any timers fire
      await service.stop();

      jest.advanceTimersByTime(1000);
      await flushPromises();

      // No translations should have occurred
      expect(mockFileTranslationService.translateFile).not.toHaveBeenCalled();
    });

    it('should handle watcher.close() errors gracefully', async () => {
      mockWatcher.close.mockRejectedValueOnce(new Error('Close failed'));

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      watchService.watch(testDir, options);

      await expect(watchService.stop()).rejects.toThrow('Close failed');
      expect(watchService.isWatching()).toBe(false);
    });

    it('should nullify watcher reference after stop', async () => {
      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      watchService.watch(testDir, options);
      await watchService.stop();

      // Calling stop again should not call watcher.close() a second time
      mockWatcher.close.mockClear();
      await watchService.stop();
      expect(mockWatcher.close).not.toHaveBeenCalled();
    });

    it('should increment errorsCount on translation failure and call onError', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const onError = jest.fn();
      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      const translationError = new Error('Network timeout');
      mockFileTranslationService.translateFile.mockRejectedValue(
        translationError
      );

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onError,
      };

      watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      jest.advanceTimersByTime(350);
      await flushPromises();

      const stats = watchService.getStats();
      expect(stats.errorsCount).toBe(1);
      expect(onError).toHaveBeenCalledWith(
        testFile,
        expect.objectContaining({ message: 'Network timeout' })
      );

      consoleErrorSpy.mockRestore();
    });
  });

  describe('abort signal', () => {
    it('should skip pending translation when abort signal is triggered', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const controller = new AbortController();

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: 300,
      });

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        abortSignal: controller.signal,
      };

      await service.watch(testDir, options);
      service.handleFileChange(testFile);

      // Abort before the debounce timer fires
      controller.abort();

      jest.advanceTimersByTime(350);
      await flushPromises();

      // Translation should NOT occur because the signal was aborted
      expect(mockFileTranslationService.translateFile).not.toHaveBeenCalled();
    });

    it('should allow translations when abort signal is not triggered', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const controller = new AbortController();

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        abortSignal: controller.signal,
      };

      await watchService.watch(testDir, options);
      watchService.handleFileChange(testFile);

      jest.advanceTimersByTime(350);
      await flushPromises();

      // Translation SHOULD occur because the signal was NOT aborted
      expect(mockFileTranslationService.translateFile).toHaveBeenCalled();
    });
  });

  describe('concurrency limit', () => {
    it('should default to concurrency of 5', () => {
      new WatchService(mockFileTranslationService);
      expect(mockPLimit).toHaveBeenCalledWith(5);
    });

    it('should accept custom concurrency', () => {
      new WatchService(mockFileTranslationService, { concurrency: 2 });
      expect(mockPLimit).toHaveBeenCalledWith(2);
    });

    it('should route translations through the concurrency limiter', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick'] });

      const limitFn = jest.fn((fn: () => Promise<any>) => fn());
      (mockPLimit as any).mockImplementation(() => limitFn);

      const service = new WatchService(mockFileTranslationService);

      const testFile = path.join(testDir, 'test.txt');
      fs.writeFileSync(testFile, 'Hello');

      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const options = {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      };

      await service.watch(testDir, options);
      service.handleFileChange(testFile);

      jest.advanceTimersByTime(350);
      await flushPromises();

      expect(limitFn).toHaveBeenCalledTimes(1);
      expect(mockFileTranslationService.translateFile).toHaveBeenCalledTimes(1);
    });
  });

  describe('per-path serialization', () => {
    const DEBOUNCE_MS = 5;
    const tick = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms));
    const afterDebounce = () => tick(DEBOUNCE_MS * 4);

    /**
     * translateFile stub whose calls are resolved by the test, recording the
     * highest number ever in flight for a single path.
     */
    const makeGatedService = () => {
      const pending: Array<{ filePath: string; release: () => void }> = [];
      const active = new Map<string, number>();
      let maxActivePerPath = 0;
      const impl = (filePath: string) => {
        const next = (active.get(filePath) ?? 0) + 1;
        active.set(filePath, next);
        maxActivePerPath = Math.max(maxActivePerPath, next);
        return new Promise<void>((resolve) => {
          pending.push({
            filePath,
            release: () => {
              active.set(filePath, (active.get(filePath) ?? 1) - 1);
              resolve();
            },
          });
        });
      };
      return { pending, impl, max: () => maxActivePerPath };
    };

    it('never runs two translations of the same file at once', async () => {
      const gate = makeGatedService();
      mockFileTranslationService.translateFile.mockImplementation(gate.impl);

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: DEBOUNCE_MS,
      });
      const testFile = path.join(testDir, 'doc.txt');
      fs.writeFileSync(testFile, 'v1');

      service.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      });

      service.handleFileChange(testFile);
      await afterDebounce();
      expect(gate.pending).toHaveLength(1);

      // A second edit lands while the first translation is still in flight.
      service.handleFileChange(testFile);
      await afterDebounce();

      expect(gate.pending).toHaveLength(1);
      expect(gate.max()).toBe(1);

      gate.pending[0]!.release();
      await afterDebounce();

      expect(gate.pending).toHaveLength(2);
      expect(gate.max()).toBe(1);
      gate.pending[1]!.release();
      await afterDebounce();
      await service.stop();
    });

    it('coalesces an edit storm during one translation into a single re-run', async () => {
      const gate = makeGatedService();
      mockFileTranslationService.translateFile.mockImplementation(gate.impl);

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: DEBOUNCE_MS,
      });
      const testFile = path.join(testDir, 'doc.txt');
      fs.writeFileSync(testFile, 'v1');

      service.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      });

      service.handleFileChange(testFile);
      await afterDebounce();

      for (let i = 0; i < 4; i++) {
        service.handleFileChange(testFile);
        await afterDebounce();
      }

      expect(gate.pending).toHaveLength(1);
      gate.pending[0]!.release();
      await afterDebounce();

      expect(gate.pending).toHaveLength(2);
      gate.pending[1]!.release();
      await afterDebounce();
      expect(gate.pending).toHaveLength(2);
      await service.stop();
    });

    it('still translates two different files concurrently', async () => {
      const gate = makeGatedService();
      mockFileTranslationService.translateFile.mockImplementation(gate.impl);

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: DEBOUNCE_MS,
      });
      const fileA = path.join(testDir, 'a.txt');
      const fileB = path.join(testDir, 'b.txt');
      fs.writeFileSync(fileA, 'a');
      fs.writeFileSync(fileB, 'b');

      service.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      });

      service.handleFileChange(fileA);
      service.handleFileChange(fileB);
      await afterDebounce();

      expect(gate.pending).toHaveLength(2);
      expect(gate.max()).toBe(1);
      gate.pending[0]!.release();
      gate.pending[1]!.release();
      await afterDebounce();
      await service.stop();
    });

    it('runs the coalesced re-run even when the first translation fails', async () => {
      const onError = jest.fn();
      const events: string[] = [];
      let call = 0;
      let releaseFirst: (() => void) | undefined;
      mockFileTranslationService.translateFile.mockImplementation(() => {
        call++;
        events.push(`start${call}`);
        if (call === 1) {
          return new Promise<void>((_resolve, reject) => {
            releaseFirst = () => {
              events.push('fail1');
              reject(new Error('boom'));
            };
          });
        }
        return Promise.resolve();
      });

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: DEBOUNCE_MS,
      });
      const testFile = path.join(testDir, 'doc.txt');
      fs.writeFileSync(testFile, 'v1');

      service.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onError,
      });

      service.handleFileChange(testFile);
      await afterDebounce();
      service.handleFileChange(testFile);
      await afterDebounce();

      releaseFirst!();
      await afterDebounce();

      expect(events).toEqual(['start1', 'fail1', 'start2']);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(mockFileTranslationService.translateFile).toHaveBeenCalledTimes(2);
      expect(service.getStats().errorsCount).toBe(1);
      await service.stop();
    });

    it('drops a coalesced re-run when stop() is called first', async () => {
      const gate = makeGatedService();
      mockFileTranslationService.translateFile.mockImplementation(gate.impl);

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: DEBOUNCE_MS,
      });
      const testFile = path.join(testDir, 'doc.txt');
      fs.writeFileSync(testFile, 'v1');

      service.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
      });

      service.handleFileChange(testFile);
      await afterDebounce();
      service.handleFileChange(testFile);
      await afterDebounce();

      await service.stop();
      gate.pending[0]!.release();
      await afterDebounce();

      expect(gate.pending).toHaveLength(1);
    });
  });

  describe('onTranslate completion', () => {
    const DEBOUNCE_MS = 5;
    const settle = () =>
      new Promise<void>((resolve) => setTimeout(resolve, DEBOUNCE_MS * 4));

    it('waits for an async onTranslate before the path is free again', async () => {
      let releaseNotify: (() => void) | undefined;
      const onTranslate = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            releaseNotify = resolve;
          })
      );
      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: DEBOUNCE_MS,
      });
      const testFile = path.join(testDir, 'doc.txt');
      fs.writeFileSync(testFile, 'v1');

      service.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onTranslate,
      });

      service.handleFileChange(testFile);
      await settle();
      expect(onTranslate).toHaveBeenCalledTimes(1);

      service.handleFileChange(testFile);
      await settle();
      expect(mockFileTranslationService.translateFile).toHaveBeenCalledTimes(1);

      releaseNotify!();
      await settle();
      expect(mockFileTranslationService.translateFile).toHaveBeenCalledTimes(2);
      await service.stop();
    });

    it('reports a rejected onTranslate through onError', async () => {
      const onError = jest.fn();
      const onTranslate = jest.fn(() =>
        Promise.reject(new Error('commit failed'))
      );
      mockFileTranslationService.translateFile.mockResolvedValue(undefined);

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: DEBOUNCE_MS,
      });
      const testFile = path.join(testDir, 'doc.txt');
      fs.writeFileSync(testFile, 'v1');

      service.watch(testDir, {
        targetLangs: ['es' as const],
        outputDir: path.join(testDir, 'output'),
        onTranslate,
        onError,
      });

      service.handleFileChange(testFile);
      await settle();

      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0]![1]).toEqual(
        expect.objectContaining({ message: 'commit failed' })
      );
      expect(service.getStats().errorsCount).toBe(1);
      await service.stop();
    });

    it('waits for an async onTranslate on the multiple-target path', async () => {
      let releaseNotify: (() => void) | undefined;
      const onTranslate = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            releaseNotify = resolve;
          })
      );
      mockFileTranslationService.translateFileToMultiple.mockResolvedValue([
        { targetLang: 'es', text: 'Hola', outputPath: '/out/doc.es.txt' },
        { targetLang: 'fr', text: 'Bonjour', outputPath: '/out/doc.fr.txt' },
      ]);

      const service = new WatchService(mockFileTranslationService, {
        debounceMs: DEBOUNCE_MS,
      });
      const testFile = path.join(testDir, 'doc.txt');
      fs.writeFileSync(testFile, 'v1');

      service.watch(testDir, {
        targetLangs: ['es' as const, 'fr' as const],
        outputDir: path.join(testDir, 'output'),
        onTranslate,
      });

      service.handleFileChange(testFile);
      await settle();
      service.handleFileChange(testFile);
      await settle();

      expect(
        mockFileTranslationService.translateFileToMultiple
      ).toHaveBeenCalledTimes(1);

      releaseNotify!();
      await settle();
      expect(
        mockFileTranslationService.translateFileToMultiple
      ).toHaveBeenCalledTimes(2);
      await service.stop();
    });
  });

  describe('output layout', () => {
    const DEBOUNCE_MS = 5;
    const settle = () =>
      new Promise<void>((resolve) => setTimeout(resolve, DEBOUNCE_MS * 4));

    let outputDir: string;
    let service: WatchService;

    beforeEach(() => {
      outputDir = path.join(testDir, 'out');
      fs.mkdirSync(outputDir, { recursive: true });
      service = new WatchService(mockFileTranslationService, {
        debounceMs: DEBOUNCE_MS,
      });
      mockFileTranslationService.translateFile.mockResolvedValue(undefined);
      mockFileTranslationService.translateFileToMultiple.mockResolvedValue([]);
    });

    afterEach(async () => {
      await service.stop();
    });

    const outputPathsOf = (): string[] =>
      mockFileTranslationService.translateFile.mock.calls.map(
        (call) => call[1]
      );

    it('gives two sources sharing a basename two different output paths', async () => {
      const a = path.join(testDir, 'a', 'doc.md');
      const b = path.join(testDir, 'b', 'doc.md');
      fs.mkdirSync(path.dirname(a), { recursive: true });
      fs.mkdirSync(path.dirname(b), { recursive: true });
      fs.writeFileSync(a, 'Hello');
      fs.writeFileSync(b, 'Good morning');

      service.watch(testDir, { targetLangs: ['es'], outputDir });
      service.handleFileChange(a);
      service.handleFileChange(b);
      await settle();

      expect(outputPathsOf()).toEqual([
        path.join(outputDir, 'a', 'doc.es.md'),
        path.join(outputDir, 'b', 'doc.es.md'),
      ]);
    });

    it('gives the multiple-target path a per-source output directory', async () => {
      const a = path.join(testDir, 'a', 'doc.md');
      fs.mkdirSync(path.dirname(a), { recursive: true });
      fs.writeFileSync(a, 'Hello');

      service.watch(testDir, { targetLangs: ['es', 'fr'], outputDir });
      service.handleFileChange(a);
      await settle();

      expect(
        mockFileTranslationService.translateFileToMultiple
      ).toHaveBeenCalledWith(
        a,
        ['es', 'fr'],
        expect.objectContaining({ outputDir: path.join(outputDir, 'a') })
      );
    });

    it('leaves a source at the top of the watched directory flat', async () => {
      const doc = path.join(testDir, 'doc.md');
      fs.writeFileSync(doc, 'Hello');

      service.watch(testDir, { targetLangs: ['es'], outputDir });
      service.handleFileChange(doc);
      await settle();

      expect(outputPathsOf()).toEqual([path.join(outputDir, 'doc.es.md')]);
    });

    it('mirrors each nested source directory even when the basenames differ', async () => {
      const a = path.join(testDir, 'a', 'one.md');
      const b = path.join(testDir, 'b', 'two.md');
      fs.mkdirSync(path.dirname(a), { recursive: true });
      fs.mkdirSync(path.dirname(b), { recursive: true });
      fs.writeFileSync(a, 'Hello');
      fs.writeFileSync(b, 'Good morning');

      service.watch(testDir, { targetLangs: ['es'], outputDir });
      service.handleFileChange(a);
      service.handleFileChange(b);
      await settle();

      expect(outputPathsOf()).toEqual([
        path.join(outputDir, 'a', 'one.es.md'),
        path.join(outputDir, 'b', 'two.es.md'),
      ]);
    });

    it('leaves the output flat when the watched path is a single file', async () => {
      const doc = path.join(testDir, 'a', 'doc.md');
      fs.mkdirSync(path.dirname(doc), { recursive: true });
      fs.writeFileSync(doc, 'Hello');

      service.watch(doc, { targetLangs: ['es'], outputDir });
      service.handleFileChange(doc);
      await settle();

      expect(outputPathsOf()).toEqual([path.join(outputDir, 'doc.es.md')]);
    });

    it('leaves the output flat for a path outside the watched root', async () => {
      const outside = path.join(testDir, 'outside');
      const doc = path.join(outside, 'doc.md');
      const watched = path.join(testDir, 'watched');
      fs.mkdirSync(outside, { recursive: true });
      fs.mkdirSync(watched, { recursive: true });
      fs.writeFileSync(doc, 'Hello');

      service.watch(watched, { targetLangs: ['es'], outputDir });
      service.handleFileChange(doc);
      await settle();

      expect(outputPathsOf()).toEqual([path.join(outputDir, 'doc.es.md')]);
    });
  });
});
