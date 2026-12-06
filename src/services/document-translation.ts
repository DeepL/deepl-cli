/**
 * Document Translation Service
 * Handles translation of binary documents (PDF, DOCX, etc.) with polling
 */

import * as fs from 'fs';
import * as path from 'path';
import { DeepLClient } from '../api/deepl-client.js';
import { atomicWriteFile } from '../utils/atomic-write.js';
import {
  DocumentTranslationOptions,
  DocumentHandle,
  DocumentStatus,
} from '../types/index.js';
import { safeReadFile } from '../utils/safe-read-file.js';
import { ValidationError, NetworkError } from '../utils/errors.js';
import { DOCUMENT_EXTENSIONS } from '../utils/file-input.js';

interface NodeErrno extends Error {
  code?: string;
}

interface DocumentTranslationResult {
  success: boolean;
  billedCharacters?: number;
  outputPath: string;
}

interface DocumentProgressUpdate {
  status: 'queued' | 'translating' | 'done' | 'error';
  secondsRemaining?: number;
  billedCharacters?: number;
  errorMessage?: string;
}

type ProgressCallback = (progress: DocumentProgressUpdate) => void;

interface TranslateDocumentOptions {
  abortSignal?: AbortSignal;
}

export const MAX_DOCUMENT_FILE_SIZE = 30 * 1024 * 1024; // 30 MB

export class DocumentTranslationService {
  private client: DeepLClient;
  private supportedExtensions = DOCUMENT_EXTENSIONS;

  // Polling configuration
  private readonly INITIAL_POLL_INTERVAL = 1000; // 1 second
  private readonly MAX_POLL_INTERVAL = 30000; // 30 seconds
  private readonly BACKOFF_MULTIPLIER = 1.5;
  private readonly MAX_POLL_ATTEMPTS = 180; // 90 minutes with 30s max interval
  private readonly TOTAL_TIMEOUT_MS = 90 * 60 * 1000; // 90 minutes total

  constructor(client: DeepLClient) {
    this.client = client;
  }

  /**
   * Translate a document from input path to output path
   * Can be cancelled via options.abortSignal
   */
  async translateDocument(
    inputPath: string,
    outputPath: string,
    options: DocumentTranslationOptions,
    progressCallback?: ProgressCallback,
    serviceOptions?: TranslateDocumentOptions
  ): Promise<DocumentTranslationResult> {
    if (options.enableDocumentMinification) {
      const ext = path.extname(inputPath).toLowerCase();
      if (ext !== '.pptx' && ext !== '.docx') {
        throw new ValidationError(
          'Document minification is only supported for PPTX and DOCX files'
        );
      }
    }

    // Sized before the read, so an oversize document is never resident.
    let fileStat: fs.Stats;
    try {
      fileStat = await fs.promises.stat(inputPath);
    } catch (err: unknown) {
      const nodeErr = err as NodeErrno;
      if (nodeErr.code === 'ENOENT') {
        throw new ValidationError(`Input file not found: ${inputPath}`);
      }
      throw err;
    }

    if (fileStat.size > MAX_DOCUMENT_FILE_SIZE) {
      const sizeMB = (fileStat.size / (1024 * 1024)).toFixed(1);
      const limitMB = (MAX_DOCUMENT_FILE_SIZE / (1024 * 1024)).toFixed(0);
      throw new ValidationError(
        `File size (${sizeMB} MB) exceeds the maximum allowed size of ${limitMB} MB. ` +
          `Please check DeepL's document size limits: https://developers.deepl.com/docs/api-reference/document`
      );
    }

    // safeReadFile rejects a symlinked input rather than following it.
    const fileBuffer = await safeReadFile(inputPath);
    const filename = path.basename(inputPath);

    const handle = await this.client.uploadDocument(fileBuffer, {
      ...options,
      filename,
    });

    const finalStatus = await this.pollDocumentStatus(
      handle,
      progressCallback,
      serviceOptions?.abortSignal
    );

    if (finalStatus.status === 'error') {
      throw new NetworkError(
        `Document translation failed: ${finalStatus.errorMessage ?? 'Unknown error'}`
      );
    }

    const translatedBuffer = await this.client.downloadDocument(handle);

    const outputDir = path.dirname(outputPath);
    await fs.promises.mkdir(outputDir, { recursive: true });

    await atomicWriteFile(outputPath, translatedBuffer);

    return {
      success: true,
      billedCharacters: finalStatus.billedCharacters,
      outputPath,
    };
  }

  /**
   * Poll document status until translation is complete
   * Can be cancelled via abortSignal
   * Has maximum retry attempts and total timeout to prevent infinite loops
   */
  private async pollDocumentStatus(
    handle: DocumentHandle,
    progressCallback?: ProgressCallback,
    abortSignal?: AbortSignal
  ): Promise<DocumentStatus> {
    let pollInterval = this.INITIAL_POLL_INTERVAL;
    let attempts = 0;
    const startTime = Date.now();
    let status: DocumentStatus;

    while (attempts < this.MAX_POLL_ATTEMPTS) {
      attempts++;

      const elapsed = Date.now() - startTime;
      if (elapsed > this.TOTAL_TIMEOUT_MS) {
        throw new ValidationError(
          `Document translation timeout exceeded (${this.TOTAL_TIMEOUT_MS / 1000 / 60} minutes). The document may still be processing on DeepL servers.`
        );
      }

      if (abortSignal?.aborted) {
        throw new ValidationError('Document translation cancelled');
      }

      status = await this.client.getDocumentStatus(handle);

      if (progressCallback) {
        progressCallback({
          status: status.status,
          secondsRemaining: status.secondsRemaining,
          billedCharacters: status.billedCharacters,
          errorMessage: status.errorMessage,
        });
      }

      if (status.status === 'done' || status.status === 'error') {
        return status;
      }

      await this.sleep(pollInterval, abortSignal);

      if (abortSignal?.aborted) {
        throw new ValidationError('Document translation cancelled');
      }

      pollInterval = Math.min(
        pollInterval * this.BACKOFF_MULTIPLIER,
        this.MAX_POLL_INTERVAL
      );
    }

    const totalMinutes = Math.round((Date.now() - startTime) / 1000 / 60);
    throw new ValidationError(
      `Document translation timed out after ~${totalMinutes} minutes. The document may still be processing on DeepL servers.`
    );
  }

  /**
   * Get list of supported document file types
   */
  getSupportedFileTypes(): string[] {
    return [...this.supportedExtensions];
  }

  /**
   * Check if a file type is supported for document translation
   */
  isDocumentSupported(filePath: string): boolean {
    const ext = path.extname(filePath).toLowerCase();
    return this.supportedExtensions.includes(ext);
  }

  /**
   * Sleep helper for polling delays
   * Can be cancelled via abortSignal
   */
  private sleep(ms: number, abortSignal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (abortSignal?.aborted) {
        reject(new ValidationError('Document translation cancelled'));
        return;
      }

      let isSettled = false;

      const timeout = setTimeout(() => {
        isSettled = true;
        if (abortSignal) {
          abortSignal.removeEventListener('abort', abortHandler);
        }
        resolve();
      }, ms);

      const abortHandler = () => {
        if (!isSettled) {
          isSettled = true;
          clearTimeout(timeout);
          reject(new ValidationError('Document translation cancelled'));
        }
      };

      abortSignal?.addEventListener('abort', abortHandler, { once: true });
    });
  }
}
