// One read-only request to Azure DevOps for a Claude session, which then needs no script of its own and no token.
//   node devopsGet.js --workspace <id> [--project <name>] "<path after _apis/>[?query]"
// For example: node devopsGet.js --workspace demo --project Api "build/builds/81/timeline"
// It prints the JSON answer. It goes through devopsClient.js, which can only read.
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { createDevopsClient } = require('./devopsClient');
const { COCKPIT_DIR } = require('./workspaceFiles');

const USAGE = 'Usage: node devopsGet.js --workspace <id> [--project <name>] "<path after _apis/>[?query]"';

function readConfig(workspaceId) {
  const file = path.join(process.env.TASK_STATUS_FOLDER || COCKPIT_DIR, workspaceId, 'workspace.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`The workspace "${workspaceId}" has no readable ${file}.`);
  }
}

async function main() {
  const { values, positionals } = parseArgs({ options: { workspace: { type: 'string' }, project: { type: 'string' } }, allowPositionals: true });
  if (!values.workspace || positionals.length !== 1) throw new Error(USAGE);
  const [apiPath, search = ''] = positionals[0].replace(/^\/?(_apis\/)?/, '').split('?');
  const query = Object.fromEntries(new URLSearchParams(search));
  const devops = createDevopsClient(readConfig(values.workspace).devops);
  return devops.getPath(apiPath, query, values.project || null);
}

main().then(
  answer => console.log(JSON.stringify(answer, null, 1)),
  error => {
    console.error(error.message);
    process.exitCode = 1;
  }
);
