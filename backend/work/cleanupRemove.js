// The only file that deletes something. Each function checks the place once more, because a mistake here destroys work.
// It relies on cleanup.js for everything else: that the checks passed just now, or that the user confirmed the loss.
const fs = require('fs/promises');
const git = require('./cleanupGit');
const { hasChanged } = require('./cleanupContent');
const { exists, findPlaceProblem, isFolderInUse, removeLinks, scanFolder } = require('./cleanupFolders');

// Nothing was deleted
class NotDeletedError extends Error {}

async function prepareFolder(folder, config) {
  const problem = await findPlaceProblem(folder, config);
  if (problem) throw new NotDeletedError(problem);
  if (await isFolderInUse(folder)) throw new NotDeletedError('A program still works in this folder or has a file of it open');
  // First the links, because deleting a folder could go through a link and delete what is behind it
  const { links } = await scanFolder(folder);
  const removed = await removeLinks(links);
  if ((await scanFolder(folder)).links.length) throw new Error('A link in the folder cannot be removed');
  return removed;
}

const isRefusedBecauseOfSubmodules = error => /containing submodules/.test(error.message);

async function refuseWhenChanged(contents, removedLinks) {
  if (await hasChanged(contents, removedLinks)) throw new NotDeletedError('Something in this copy changed just now. Check everything again');
}

// With "--force" git looks at nothing, and without it git does not mind ignored files. So the last look is always our own.
async function removeWithGit(copy, { isLossConfirmed, contents, removedLinks }) {
  if (!isLossConfirmed) {
    await refuseWhenChanged(contents, removedLinks);
    try {
      return await git.removeWorktree(copy.commonFolder, copy.path);
    } catch (error) {
      if (!isRefusedBecauseOfSubmodules(error)) throw error;
    }
  }
  await refuseWhenChanged(contents, removedLinks);
  return git.removeWorktree(copy.commonFolder, copy.path, { isForced: true });
}

async function describeRest(folder, error) {
  const isRegistered = await fs.access(`${folder}/.git`).then(() => true, () => false);
  if (isRegistered) return `Git did not delete it: ${error ? error.message.split('\n')[0] : 'no reason given'}`;
  const { files } = await scanFolder(folder);
  return `Only a part was deleted. ${files.length} files are still in ${folder}. Close the programs that use them and delete the folder by hand`;
}

// "git worktree prune" is never used: it also forgets the copies of other tasks whose drive is only disconnected
async function forgetLinkedSubmodules(linkedSubmodules) {
  for (const { commonFolder, folder } of linkedSubmodules) await git.removeWorktree(commonFolder, folder).catch(() => {});
}

async function removeCopy(copy, { config, isLossConfirmed, contents, linkedSubmodules }) {
  if (copy.isGone) {
    const problem = await findPlaceProblem(copy.path, config, { isGone: true });
    if (problem) throw new NotDeletedError(problem);
    return git.removeWorktree(copy.commonFolder, copy.path);
  }
  const links = await prepareFolder(copy.path, config);
  let gitError = null;
  try {
    await removeWithGit(copy, { isLossConfirmed, contents, removedLinks: links.paths });
  } catch (error) {
    if (error instanceof NotDeletedError) {
      await links.restore();
      throw error;
    }
    gitError = error;
  }
  if (await exists(copy.path)) {
    const reason = await describeRest(copy.path, gitError);
    if (reason.startsWith('Git did not delete')) await links.restore();
    throw new Error(reason);
  }
  if (gitError) throw new Error(`The folder is deleted, but git says: ${gitError.message.split('\n')[0]}`);
  return forgetLinkedSubmodules(linkedSubmodules);
}

async function removeFolder(folder, config) {
  if (await findPlaceProblem(folder, config) === null && (await scanFolder(folder)).repos.length) throw new NotDeletedError('There is a repo in this folder');
  await prepareFolder(folder, config);
  await fs.rm(folder, { recursive: true, maxRetries: 3 });
}

async function removeBranch(branch) {
  const [ref] = await git.readRefs(branch.commonFolder, `refs/heads/${branch.name}`);
  if (!ref || ref.commit !== branch.commit) throw new NotDeletedError('The branch changed just now');
  await git.deleteBranch(branch.commonFolder, branch.name);
}

module.exports = { NotDeletedError, removeCopy, removeFolder, removeBranch };
