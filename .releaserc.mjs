const gitlabProjectUrl = process.env.CI_PROJECT_URL;
const publicRepositoryUrl = 'https://github.com/DeepL/deepl-cli';

// Commit bodies end in attribution trailers, and the parser folds everything
// after a BREAKING CHANGE footer into the note, trailers included.
const TRAILER_LINE = /^(?:🤖 Generated with \[Claude Code\]|co-authored-by:)/i;

function stripTrailers(text) {
  return text
    .split('\n')
    .filter((line) => !TRAILER_LINE.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function finalizeContext(context) {
  const noteGroups = (context.noteGroups ?? [])
    .map((group) => ({
      ...group,
      notes: group.notes
        .map((note) => ({ ...note, text: stripTrailers(note.text) }))
        .filter((note) => note.text !== ''),
    }))
    .filter((group) => group.notes.length > 0);
  return { ...context, noteGroups };
}

// The release job's CI image ships semantic-release with these plugins and the
// conventionalcommits preset, so they are deliberately not in devDependencies.
export default {
  branches: ['main'],
  repositoryUrl: gitlabProjectUrl ? `${gitlabProjectUrl}.git` : undefined,
  plugins: [
    [
      '@semantic-release/commit-analyzer',
      {
        preset: 'conventionalcommits',
        releaseRules: [
          { breaking: true, release: 'major' },
          { type: 'build', release: false },
          { type: 'ci', release: false },
          { type: 'docs', release: false },
          { type: 'feat', release: 'minor' },
          { type: 'fix', release: 'patch' },
          { type: 'perf', release: 'patch' },
        ],
      },
    ],
    [
      '@semantic-release/release-notes-generator',
      {
        preset: 'conventionalcommits',
        presetConfig: {
          types: [
            { type: 'build', hidden: true },
            { type: 'ci', hidden: true },
            { type: 'docs', hidden: true },
            { type: 'feat', section: 'Added' },
            { type: 'perf', section: 'Changed' },
            { type: 'fix', section: 'Fixed' },
          ],
          commitUrlFormat: `${publicRepositoryUrl}/commit/{{hash}}`,
          compareUrlFormat: `${publicRepositoryUrl}/compare/{{previousTag}}...{{currentTag}}`,
          issueUrlFormat: `${publicRepositoryUrl}/issues/{{id}}`,
        },
        writerOpts: { finalizeContext },
      },
    ],
    [
      '@semantic-release/changelog',
      { changelogFile: 'CHANGELOG.md', changelogTitle: '# Changelog' },
    ],
    '@semantic-release/npm',
    [
      '@semantic-release/git',
      {
        assets: ['package.json', 'package-lock.json', 'CHANGELOG.md'],
        message:
          'chore(release): ${nextRelease.version}\n\n${nextRelease.notes}',
      },
    ],
    [
      '@semantic-release/gitlab',
      {
        gitlabUrl: 'https://gitlab.com',
        assets: [{ path: 'CHANGELOG.md' }],
      },
    ],
  ],
};
