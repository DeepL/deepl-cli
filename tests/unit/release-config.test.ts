import { spawnSync } from 'child_process';
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface Note {
  title: string;
  text: string;
}

interface NoteGroup {
  title: string;
  notes: Note[];
}

interface Context {
  version: string;
  noteGroups: NoteGroup[];
}

// .releaserc.mjs is ESM, which jest's CJS transform cannot import, so
// finalizeContext runs in a child process.
function finalizeContext(context: Context): Context {
  const script = `
    import { pathToFileURL } from 'node:url';
    const { default: config } = await import(pathToFileURL(${JSON.stringify(
      path.join(REPO_ROOT, '.releaserc.mjs')
    )}).href);
    const entry = config.plugins.find(
      (p) => Array.isArray(p) && p[0] === '@semantic-release/release-notes-generator'
    );
    const context = JSON.parse(process.env.RELEASE_CONTEXT);
    process.stdout.write(JSON.stringify(entry[1].writerOpts.finalizeContext(context)));
  `;
  const result = spawnSync('node', ['--input-type=module', '-e', script], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    env: { ...process.env, RELEASE_CONTEXT: JSON.stringify(context) },
  });
  if (result.status !== 0) {
    throw new Error(`finalizeContext failed: ${result.stderr}`);
  }
  return JSON.parse(result.stdout) as Context;
}

describe('.releaserc.mjs finalizeContext', () => {
  const noteText = [
    '`deepl auth set-key <KEY>` exits 6. Use',
    '`deepl auth set-key --from-stdin < keyfile` instead.',
  ].join('\n');

  // The parser folds everything after a BREAKING CHANGE footer into the note.
  const context: Context = {
    version: '2.0.0',
    noteGroups: [
      {
        title: 'BREAKING CHANGES',
        notes: [
          {
            title: 'BREAKING CHANGE',
            text: [
              noteText,
              '',
              '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
              '',
              'Co-Authored-By: Claude <noreply@anthropic.com>',
              'co-authored-by: A Person <person@example.com>',
            ].join('\n'),
          },
          {
            title: 'BREAKING CHANGE',
            text: 'Co-Authored-By: A Person <person@example.com>',
          },
        ],
      },
    ],
  };

  it('should drop commit trailer lines from breaking-change notes', () => {
    const notes = finalizeContext(context).noteGroups.flatMap((g) => g.notes);

    for (const note of notes) {
      expect(note.text).not.toMatch(/Generated with \[Claude Code\]/);
      expect(note.text).not.toMatch(/co-authored-by/i);
    }
  });

  it('should keep the breaking-change note text', () => {
    const result = finalizeContext(context);

    expect(result.version).toBe('2.0.0');
    expect(result.noteGroups).toEqual([
      {
        title: 'BREAKING CHANGES',
        notes: [{ title: 'BREAKING CHANGE', text: noteText }],
      },
    ]);
  });

  it('should not leave blank lines inside the breaking-change list', () => {
    const notes = finalizeContext(context).noteGroups.flatMap((g) => g.notes);

    expect(notes).toHaveLength(1);
    for (const note of notes) {
      expect(note.text).not.toMatch(/\n\s*\n/);
      expect(note.text).toBe(note.text.trim());
    }
  });
});
