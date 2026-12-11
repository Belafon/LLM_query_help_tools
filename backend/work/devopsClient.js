// Read-only Azure DevOps client. It offers only GET and WIQL queries, so no caller can change anything in DevOps.
const { sendDevopsRequest } = require('./devopsRequest');

const MAX_IDS_PER_CALL = 200;

function chunk(list, size) {
  const chunks = [];
  for (let start = 0; start < list.length; start += size) chunks.push(list.slice(start, start + size));
  return chunks;
}

function createDevopsClient(devopsConfig) {
  const { apiVersion } = devopsConfig;
  const request = (apiPath, options) => sendDevopsRequest(devopsConfig, apiPath, options);

  function get(apiPath, query = {}, project = null) {
    const search = new URLSearchParams({ ...query, 'api-version': apiVersion });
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
    }
  };
}

module.exports = { createDevopsClient };
