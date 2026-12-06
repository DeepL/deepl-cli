import * as fs from 'fs';
import * as path from 'path';
import { ValidationError } from './errors.js';

/** Extensions `translate` handles through the text-file service. */
export const FILE_TRANSLATION_EXTENSIONS: readonly string[] = [
  '.txt',
  '.md',
  '.json',
  '.yaml',
  '.yml',
];

/** Extensions the DeepL document API accepts. */
export const DOCUMENT_EXTENSIONS: readonly string[] = [
  '.pdf',
  '.docx',
  '.doc',
  '.pptx',
  '.xlsx',
  '.txt',
  '.html',
  '.htm',
  '.xlf',
  '.xliff',
  '.srt',
  '.jpg',
  '.jpeg',
  '.png',
];

const FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  ...FILE_TRANSLATION_EXTENSIONS,
  ...DOCUMENT_EXTENSIONS,
]);

const URL_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const PATH_PREFIX = /^(?:\/|\.{1,2}[\\/]|~[\\/]|[a-zA-Z]:[\\/])/;

/**
 * Whether a command argument reads as a file path rather than text to send to
 * the API: it ends in an extension the CLI translates as a file or document,
 * and either has no whitespace (`report.pdf`, `docs/guide.docx`) or starts like
 * a path (`/`, `./`, `../`, `~/`, `C:\`). Text that merely contains a slash
 * (`and/or`) or a sentence ending in a file name stays text.
 */
export function looksLikeFilePath(input: string): boolean {
  if (input === '' || URL_SCHEME.test(input)) {
    return false;
  }
  if (!FILE_EXTENSIONS.has(path.extname(input).toLowerCase())) {
    return false;
  }
  return !/\s/.test(input) || PATH_PREFIX.test(input);
}

/**
 * Refuses a path-like argument that names no existing file, so a mistyped path
 * fails locally instead of being sent to the API (and billed) as text.
 */
export function assertNoMissingFileInput(input: string): void {
  if (looksLikeFilePath(input) && !fs.existsSync(input)) {
    throw new ValidationError(
      `File not found: ${input}`,
      'Check the path. To send this exact text to the API instead, pipe it on stdin.'
    );
  }
}
