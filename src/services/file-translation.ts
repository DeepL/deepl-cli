/**
 * File Translation Service
 * Handles translation of files with format preservation
 */

import * as fs from 'fs';
import * as path from 'path';
import { TranslationService } from './translation.js';
import { TranslationOptions, Language } from '../types/index.js';
import { ValidationError } from '../utils/errors.js';
import { atomicWriteFile } from '../utils/atomic-write.js';
import { safeReadFile } from '../utils/safe-read-file.js';
import type { StructuredFileTranslationService } from './structured-file-translation.js';
import { FILE_TRANSLATION_EXTENSIONS } from '../utils/file-input.js';

interface NodeErrno extends Error {
  code?: string;
}

interface FileTranslationOptions {
  preserveCode?: boolean;
  /** Bypasses the cache read and write for every request the file produces. */
  skipCache?: boolean;
}

interface MultipleFileOptions {
  outputDir?: string;
}

interface FileMultiTargetResult {
  targetLang: Language;
  text: string;
  outputPath?: string;
}

export class FileTranslationService {
  private translationService: TranslationService;
  private supportedExtensions = FILE_TRANSLATION_EXTENSIONS;
  private structuredService?: StructuredFileTranslationService;

  constructor(translationService: TranslationService) {
    this.translationService = translationService;
  }

  private async getStructuredService(): Promise<StructuredFileTranslationService> {
    if (!this.structuredService) {
      const { StructuredFileTranslationService: Cls } =
        await import('./structured-file-translation.js');
      this.structuredService = new Cls(this.translationService);
    }
    return this.structuredService;
  }

  private isStructuredExt(filePath: string): boolean {
    const ext = path.extname(filePath).toLowerCase();
    return ['.json', '.yaml', '.yml'].includes(ext);
  }

  /**
   * Translate a single file
   */
  async translateFile(
    inputPath: string,
    outputPath: string,
    options: TranslationOptions,
    fileOptions: FileTranslationOptions = {}
  ): Promise<void> {
    if (!this.isSupportedFile(inputPath)) {
      throw new ValidationError(
        `Unsupported file type: ${path.extname(inputPath)}`,
        'Run: deepl languages --type document to see supported document formats'
      );
    }

    if (this.isStructuredExt(inputPath)) {
      const svc = await this.getStructuredService();
      return svc.translateFile(inputPath, outputPath, options, fileOptions);
    }

    // safeReadFile rejects a symlinked input rather than following it.
    let content: string;
    try {
      content = await safeReadFile(inputPath, 'utf-8');
    } catch (err: unknown) {
      const nodeErr = err as NodeErrno;
      if (nodeErr.code === 'ENOENT') {
        throw new ValidationError(`Input file not found: ${inputPath}`);
      }
      throw err;
    }

    if (!content || content.trim() === '') {
      throw new ValidationError('Cannot translate empty file');
    }

    const result = await this.translationService.translate(
      content,
      options,
      fileOptions
    );

    // --output - : write to stdout
    if (outputPath === '-') {
      process.stdout.write(result.text);
      return;
    }

    const outputDir = path.dirname(outputPath);
    await fs.promises.mkdir(outputDir, { recursive: true });

    await atomicWriteFile(outputPath, result.text, 'utf-8');
  }

  /**
   * Translate file to multiple target languages
   */
  async translateFileToMultiple(
    inputPath: string,
    targetLangs: Language[],
    options: Omit<TranslationOptions, 'targetLang'> & MultipleFileOptions = {},
    fileOptions: FileTranslationOptions = {}
  ): Promise<FileMultiTargetResult[]> {
    if (!this.isSupportedFile(inputPath)) {
      throw new ValidationError(
        `Unsupported file type: ${path.extname(inputPath)}`,
        'Run: deepl languages --type document to see supported document formats'
      );
    }

    if (this.isStructuredExt(inputPath)) {
      const svc = await this.getStructuredService();
      return svc.translateFileToMultiple(
        inputPath,
        targetLangs,
        options,
        fileOptions
      );
    }

    // safeReadFile rejects a symlinked input rather than following it.
    let content: string;
    try {
      content = await safeReadFile(inputPath, 'utf-8');
    } catch (err: unknown) {
      const nodeErr = err as NodeErrno;
      if (nodeErr.code === 'ENOENT') {
        throw new ValidationError(`Input file not found: ${inputPath}`);
      }
      throw err;
    }

    if (!content || content.trim() === '') {
      throw new ValidationError('Cannot translate empty file');
    }

    const translationResults =
      await this.translationService.translateToMultiple(content, targetLangs, {
        ...options,
        skipCache: fileOptions.skipCache,
      });

    const results: FileMultiTargetResult[] = translationResults.map((r) => ({
      targetLang: r.targetLang,
      text: r.text,
    }));

    if (options.outputDir) {
      const outputDir = options.outputDir;
      await fs.promises.mkdir(outputDir, { recursive: true });

      const inputFilename = path.basename(inputPath);
      const ext = path.extname(inputFilename);
      const basename = path.basename(inputFilename, ext);

      for (const result of results) {
        const outputFilename = `${basename}.${result.targetLang}${ext}`;
        const outputPath = path.join(outputDir, outputFilename);
        await atomicWriteFile(outputPath, result.text, 'utf-8');
        result.outputPath = outputPath;
      }
    }

    return results;
  }

  /**
   * Get list of supported file extensions
   * Returns a readonly array to avoid unnecessary copies
   */
  getSupportedFileTypes(): readonly string[] {
    return this.supportedExtensions;
  }

  /**
   * Check if file type is supported
   * SECURITY: Validates file type, resolves symlinks if file exists, and checks file is regular file
   */
  isSupportedFile(filePath: string): boolean {
    const ext = path.extname(filePath).toLowerCase();

    // Check extension first (works even if file doesn't exist)
    if (!this.supportedExtensions.includes(ext)) {
      return false;
    }

    // If file doesn't exist, extension check is sufficient (e.g., for validation before creation)
    if (!fs.existsSync(filePath)) {
      return true;
    }

    try {
      const realPath = fs.realpathSync(filePath);
      const realExt = path.extname(realPath).toLowerCase();

      // Verify real extension matches (prevents symlink to non-text file)
      if (!this.supportedExtensions.includes(realExt)) {
        return false;
      }

      // Check if file is a regular file (not device, socket, etc.)
      const stats = fs.lstatSync(filePath);
      if (!stats.isFile()) {
        return false;
      }

      return true;
    } catch {
      // If security check fails (permission denied, etc.), reject
      return false;
    }
  }
}
