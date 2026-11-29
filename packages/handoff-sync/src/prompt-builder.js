export function buildCopyReadyPrompt(manifest) {
  const lines = [
    '```text',
    `HANDOFF TARGET: ${manifest.target}`,
    `TASK: ${manifest.taskTitle}`,
    ...(manifest.timestamp ? [`TIMESTAMP: ${manifest.timestamp}`] : []),
    `GIT BRANCH: ${manifest.git.branch || 'none'}`,
    `GIT COMMIT: ${manifest.git.commitSha || 'none'}`,
    `DIRTY FILES: ${manifest.git.dirtyFiles ?? 'unknown'}`,
    `FILES HASHED: ${manifest.fileCount}`,
    'VERIFY: Run handoff-sync verify before resuming work.',
    `TESTS: passed=${manifest.verification.testsPassed ?? 'n/a'} failed=${manifest.verification.testsFailed ?? 'n/a'}`,
    `LINT: ${manifest.verification.lintStatus || 'n/a'}`,
    'BOUNDARY: Keep all edits strictly local for explicit review. Do not push, open PRs, or post comments without approval.',
    '```'
  ];
  return `${lines.join('\n')}\n`;
}
