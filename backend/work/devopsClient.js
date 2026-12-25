// Read-only Azure DevOps client. It offers only GET and WIQL queries, so no caller can change anything in DevOps.
const { sendDevopsRequest } = require('./devopsRequest');

const MAX_IDS_PER_CALL = 200;
// These endpoints exist only as preview versions
const COMMENTS_API_VERSION = '7.1-preview.4';
const POLICY_API_VERSION = '7.1-preview.1';

function chunk(list, size) {
  const chunks = [];
  for (let start = 0; start < list.length; start += size) chunks.push(list.slice(start, start + size));
  return chunks;
}

function createDevopsClient(devopsConfig) {
  const { apiVersion } = devopsConfig;
  const request = (apiPath, options) => sendDevopsRequest(devopsConfig, apiPath, options);

  // A call to a preview endpoint passes its own 'api-version' in the query
  function get(apiPath, query = {}, project = null) {
    const search = new URLSearchParams({ 'api-version': apiVersion, ...query });
    return sendDevopsRequest(project ? { ...devopsConfig, url: `${devopsConfig.url}/${encodeURIComponent(project)}` } : devopsConfig, `${apiPath}?${search}`);
  }

  async function getWorkItems(ids, query) {
    const answers = await Promise.all(chunk(ids, MAX_IDS_PER_CALL).map(part =>
      get('wit/workitems', { ids: part.join(','), errorPolicy: 'omit', ...query })));
    // Items that do not exist or may not be read come back as null
    return answers.flatMap(answer => answer.value).filter(Boolean);
  }

  return {
    async getMyUserId() {
      // This endpoint exists only as a preview version, so it must be called without one
      return (await request('connectionData')).authenticatedUser.id;
    },
    async queryWorkItemIds(wiql) {
      const answer = await request(`wit/wiql?api-version=${apiVersion}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: wiql })
      });
      return answer.workItems.map(item => item.id);
    },
    getWorkItemsWithRelations: ids => getWorkItems(ids, { $expand: 'relations' }),
    getWorkItemFields: (ids, fields) => getWorkItems(ids, { fields: fields.join(',') }),
    async getActivePullRequests(creatorId) {
      return (await get('git/pullrequests', {
        'searchCriteria.status': 'active', 'searchCriteria.creatorId': creatorId, $top: 500
      })).value;
    },
    // Also the user's own ones, because DevOps adds the author as a reviewer of some PRs
    async getPullRequestsToReview(reviewerId) {
      return (await get('git/pullrequests', {
        'searchCriteria.status': 'active', 'searchCriteria.reviewerId': reviewerId, $top: 500
      })).value;
    },
    async getPullRequestWorkItemIds(repositoryId, pullRequestId) {
      return (await get(`git/repositories/${repositoryId}/pullRequests/${pullRequestId}/workitems`)).value.map(({ id }) => Number(id));
    },
    getPullRequest: pullRequestId => get(`git/pullrequests/${pullRequestId}`),
    // The newest finished builds of all pull requests in a project
    async getPullRequestBuilds(project) {
      return (await get('build/builds', {
        reasonFilter: 'pullRequest', statusFilter: 'completed', queryOrder: 'finishTimeDescending', $top: 100
      }, project)).value;
    },
    async getThreads(repositoryId, pullRequestId) {
      return (await get(`git/repositories/${repositoryId}/pullRequests/${pullRequestId}/threads`)).value;
    },
    async getBranches(repositoryId) {
      return (await get(`git/repositories/${repositoryId}/refs`, { filter: 'heads/' })).value;
    },
    // The newest comments first. The answer also has the number of all comments, in totalCount.
    getWorkItemComments: (project, workItemId, top) => get(`wit/workItems/${workItemId}/comments`, {
      $top: top, order: 'desc', 'api-version': COMMENTS_API_VERSION
    }, project),
    // The build, reviewer and other branch policies of a PR, with their results
    async getPolicyEvaluations(project, projectId, pullRequestId) {
      return (await get('policy/evaluations', {
        artifactId: `vstfs:///CodeReview/CodeReviewId/${projectId}/${pullRequestId}`, 'api-version': POLICY_API_VERSION
      }, project)).value;
    },
    // The steps of a build, each with the errors it reported
    async getBuildTimeline(project, buildId) {
      return (await get(`build/builds/${buildId}/timeline`, {}, project)).records || [];
    },
    // Any other read, for example for a command line tool. A path with "?" keeps its parameters, and
    // the query can pass its own 'api-version'.
    getPath(apiPath, query = {}, project = null) {
      const [pathPart, search = ''] = String(apiPath).replace(/^\/+/, '').replace(/^_apis\//, '').split('?');
      return get(pathPart, { ...Object.fromEntries(new URLSearchParams(search)), ...query }, project);
    }
  };
}

module.exports = { createDevopsClient };
