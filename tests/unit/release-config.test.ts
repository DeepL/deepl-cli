import { spawnSync } from 'child_process';
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

// .releaserc.mjs and the release-notes generator are ESM, which jest's CJS
// transform cannot import, so the notes are rendered in a child process.
function renderNotes(message: string): {
  status: number;
  stdout: string;
  stderr: string;
} {
  const script = `
    import { pathToFileURL } from 'node:url';
    const { default: config } = await import(pathToFileURL(${JSON.stringify(
      path.join(REPO_ROOT, '.releaserc.mjs')
    )}).href);
    const { generateNotes } = await import('@semantic-release/release-notes-generator');
    const entry = config.plugins.find(
      (p) => Array.isArray(p) && p[0] === '@semantic-release/release-notes-generator'
    );
    const notes = await generateNotes(entry[1], {
      commits: [{ hash: 'a'.repeat(40), message: process.env.COMMIT_MESSAGE }],
      lastRelease: { gitTag: 'v1.0.0' },
      nextRelease: { gitTag: 'v2.0.0', version: '2.0.0' },
      options: { repositoryUrl: 'https://gitlab.com/example/deepl-cli.git' },
      cwd: ${JSON.stringify(REPO_ROOT)},
    });
    process.stdout.write(notes);
  `;
  const result = spawnSync('node', ['--input-type=module', '-e', script], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    env: { ...process.env, COMMIT_MESSAGE: message },
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

describe('.releaserc.mjs release notes', () => {
  const message = [
    'feat(auth)!: read the API key from stdin',
    '',
    'BREAKING CHANGE: `deepl auth set-key <KEY>` exits 6. Use',
    '`deepl auth set-key --from-stdin < keyfile` instead.',
    '',
    '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
    '',
    'Co-Authored-By: Claude <noreply@anthropic.com>',
    'co-authored-by: A Person <person@example.com>',
  ].join('\n');

  it('should drop commit trailer lines from breaking-change notes', () => {
    const result = renderNotes(message);

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).not.toMatch(/Generated with \[Claude Code\]/);
    expect(result.stdout).not.toMatch(/co-authored-by/i);
  });

  it('should keep the breaking-change note text', () => {
    const result = renderNotes(message);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      '* **auth:** `deepl auth set-key <KEY>` exits 6. Use\n' +
        '`deepl auth set-key --from-stdin < keyfile` instead.\n'
    );
    expect(result.stdout).toMatch(
      /### Added\n\n\* \*\*auth:\*\* read the API key from stdin/
    );
  });

  it('should not leave blank lines inside the breaking-change list', () => {
    const result = renderNotes(message);
    const section =
      result.stdout.split('### ⚠ BREAKING CHANGES')[1]?.split('### ')[0] ?? '';

    expect(section.trim()).toBe(
      '* **auth:** `deepl auth set-key <KEY>` exits 6. Use\n' +
        '`deepl auth set-key --from-stdin < keyfile` instead.'
    );
  });
});
