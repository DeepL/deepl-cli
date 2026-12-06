import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  assertNoMissingFileInput,
  DOCUMENT_EXTENSIONS,
  FILE_TRANSLATION_EXTENSIONS,
  looksLikeFilePath,
} from '../../src/utils/file-input';
import { ValidationError } from '../../src/utils/errors';

describe('file-input', () => {
  describe('looksLikeFilePath()', () => {
    it.each([
      'report.pdf',
      'nonexistent.txt',
      'README.MD',
      '/nonexistent/file.pdf',
      'docs/guide.docx',
      'C:\\Users\\me\\file.docx',
      './my notes.md',
      '../shared/slides 2024.pptx',
      '~/My Documents/report.pdf',
      'D:\\Team Drive\\notes.txt',
    ])('treats %j as a file path', (input) => {
      expect(looksLikeFilePath(input)).toBe(true);
    });

    it.each([
      '',
      'Hello world',
      'and/or',
      'v1.0/beta',
      'e.g.',
      'file.xyz',
      'See the attached report.pdf',
      'Please read\nnotes.txt',
      'https://example.com/file.pdf',
      'ftp://files.example.com/a.txt',
    ])('treats %j as text', (input) => {
      expect(looksLikeFilePath(input)).toBe(false);
    });

    it('covers every extension the file and document services accept', () => {
      for (const ext of [
        ...FILE_TRANSLATION_EXTENSIONS,
        ...DOCUMENT_EXTENSIONS,
      ]) {
        expect(looksLikeFilePath(`missing${ext}`)).toBe(true);
      }
    });
  });

  describe('assertNoMissingFileInput()', () => {
    let dir: string;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepl-file-input-'));
    });

    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('throws a file-not-found ValidationError for a path-like input that does not exist', () => {
      const missing = path.join(dir, 'report.pdf');

      expect(() => assertNoMissingFileInput(missing)).toThrow(ValidationError);
      expect(() => assertNoMissingFileInput(missing)).toThrow(
        `File not found: ${missing}`
      );
    });

    it('tells the user how to translate the text literally', () => {
      let caught: unknown;
      try {
        assertNoMissingFileInput('report.pdf');
      } catch (e) {
        caught = e;
      }

      expect(caught).toBeInstanceOf(ValidationError);
      expect((caught as ValidationError).exitCode).toBe(6);
      expect((caught as ValidationError).suggestion).toMatch(/stdin/);
    });

    it('accepts a path-like input that exists', () => {
      const existing = path.join(dir, 'notes.txt');
      fs.writeFileSync(existing, 'hi');

      expect(() => assertNoMissingFileInput(existing)).not.toThrow();
    });

    it('accepts text', () => {
      expect(() => assertNoMissingFileInput('and/or')).not.toThrow();
      expect(() => assertNoMissingFileInput('Hello world')).not.toThrow();
    });
  });
});
