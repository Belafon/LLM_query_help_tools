import { describePullRequestStage } from './workTexts';

const pullRequest = (id, repo, more = {}) => ({ id, repo, isDraft: false, ...more });

test('the tag of a task is one word, and its tooltip names the pull requests', () => {
  expect(describePullRequestStage({ pullRequestStage: 'none' })).toEqual({ word: 'None', detail: 'No pull request yet' });
  expect(describePullRequestStage({
    pullRequestStage: 'mixed',
    pullRequests: [pullRequest(12, 'Api', { isDraft: true }), pullRequest(13, 'Web')],
    otherPullRequests: [pullRequest(10, 'Lib', { isMerged: true }), pullRequest(11, 'Api', { isMerged: true })],
  })).toEqual({ word: 'Mixed', detail: 'Pull requests: 1 draft (Api 12), 1 published (Web 13), 2 merged (Lib 10, Api 11)' });
});

test('there is no tag when the backend does not say how far the pull requests are', () => {
  expect(describePullRequestStage({ pullRequestStage: null })).toBeNull();
  expect(describePullRequestStage({ pullRequests: [pullRequest(1, 'Api')] })).toBeNull();
});
