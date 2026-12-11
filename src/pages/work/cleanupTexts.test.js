import { describeConfirmation, describeCounts, describeSize, explainFinding } from './cleanupTexts';

test('the button names every kind that is deleted', () => {
  const items = ['copy', 'branch', 'copy', 'folder'].map(kind => ({ kind }));
  expect(describeCounts(items)).toBe('2 copies, 1 folder with plans and 1 local branch');
  expect(describeCounts([{ kind: 'branch' }])).toBe('1 local branch');
});

test('the extra tick says what gets lost', () => {
  expect(describeConfirmation(['2 files not in git: a.md, b.sql'])).toBe('Delete it although 2 files are not in git');
  expect(describeConfirmation(['1 changed file: a.cs', '1 commit not found on the server']))
    .toBe('Delete it although 1 changed file is not saved in git and 1 commit is only on this PC');
});

test('older commits that only the copy has are explained', () => {
  const finding = '3 older commits only in the history of this copy in libs/a';
  expect(explainFinding(finding)).toContain('no branch here has any more');
  expect(describeConfirmation([finding])).toBe('Delete it although 3 older commits are only in this copy');
});

test('the extra tick points to the warnings when they are many or unknown', () => {
  expect(describeConfirmation(['Something new'])).toBe('Delete it anyway, I read the warning above');
  expect(describeConfirmation(['1 changed file: a', '1 file not in git: b', 'A merge is not finished']))
    .toBe('Delete it anyway, I read the 3 warnings above');
});

test('a stash that stays is not described as lost', () => {
  expect(explainFinding('1 stash made here. It stays in the main clone')).toContain('not deleted');
  expect(explainFinding('1 stash in libs/a')).toContain('deleted together with this copy');
  expect(explainFinding('Something new')).toBe('');
});

test('sizes are readable', () => {
  expect([0, 5000, 300 * 1024 ** 2, 1000 * 1024 ** 2].map(describeSize)).toEqual(['No files', 'Less than 1 MB', '300 MB', '1.0 GB']);
});
