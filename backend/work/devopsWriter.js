// The only file that can change something in DevOps. It can do exactly two things: set the state of a task,
// and add the comment that says what a task in the state Waiting waits for.
const { sendDevopsRequest } = require('./devopsRequest');

const WAITING = 'Waiting';
// DevOps answers with one of these when the `test` of the revision fails
const CHANGED_MEANWHILE = [409, 412];

const listTasks = ids => ids.map(id => `#${id}`).join(', ');

// The change was refused or only a part of it was done. `changed` and `notChanged` are work item ids.
class StateChangeError extends Error {
  constructor(message, { status, changed = [], notChanged = [] }) {
    super(message);
    Object.assign(this, { status, changed, notChanged });
  }
}

// The comment is HTML in DevOps
const escapeHtml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const nameOfChanger = ({ fields = {} }) => (fields['System.ChangedBy'] || {}).displayName || '';

async function readStates(devopsConfig, ids) {
  const query = new URLSearchParams({ ids: ids.join(','), fields: 'System.State,System.ChangedBy', 'api-version': devopsConfig.apiVersion });
  const { value } = await sendDevopsRequest(devopsConfig, `wit/workitems?${query}`);
  return new Map(value.map(item => [item.id, { rev: item.rev, state: item.fields['System.State'], who: nameOfChanger(item) }]));
}

function changeOneState(devopsConfig, { id, rev, state, comment }) {
  return sendDevopsRequest(devopsConfig, `wit/workitems/${Number(id)}?api-version=${devopsConfig.apiVersion}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json-patch+json' },
    body: JSON.stringify([
      { op: 'test', path: '/rev', value: rev },
      { op: 'add', path: '/fields/System.State', value: state },
      ...(state === WAITING ? [{ op: 'add', path: '/fields/System.History', value: escapeHtml(comment) }] : [])
    ])
  });
}

// Returns who changed it, as DevOps says. Without an answer, or with the 5xx of a proxy or a broken server, it is not known
// whether DevOps did the change, so the work item is read again.
async function changeAndConfirm(devopsConfig, item, state, comment) {
  try {
    return nameOfChanger(await changeOneState(devopsConfig, { ...item, state, comment }));
  } catch (error) {
    if (error.status && error.status < 500) throw error;
    const now = await readStates(devopsConfig, [item.id]).then(states => states.get(item.id), () => null);
    if (!now) throw Object.assign(error, { isUnknown: true });
    if (now.state !== state || now.rev === item.rev) throw error;
    return now.who;
  }
}

const MEANWHILE = 'Somebody changed this task in the meantime. It was loaded again, so check it and click again.';

function toStateChangeError(error, failedId, changed, openIds) {
  const isConflict = CHANGED_MEANWHILE.includes(error.status);
  const notChanged = openIds.filter(id => !(error.isUnknown && id === failedId));
  const done = changed.length ? `Changed: ${listTasks(changed)}. ` : '';
  const left = notChanged.length ? `Not changed: ${listTasks(notChanged)}. ` : '';
  const reason = error.isUnknown
    ? `DevOps did not confirm the change, so it is not known whether #${failedId} was changed. Open it in DevOps and check it.`
    : isConflict ? 'Somebody changed it in the meantime.' : error.message;
  return new StateChangeError(isConflict && !changed.length ? MEANWHILE : `${done}${left}${reason}`, {
    status: isConflict || changed.length ? 409 : 502, changed, notChanged
  });
}

/**
 * Changes all `items` ({ id, rev }, as the user saw them) to `state`. Nothing is undone when a later one fails.
 * `onChanged` gets { id, from, to, who } after each change that DevOps confirmed.
 */
async function setState(devopsConfig, { items, state, comment = '', onChanged }) {
  const ids = items.map(item => item.id);
  const current = await readStates(devopsConfig, ids);
  if (items.some(({ id, rev }) => !current.has(id) || current.get(id).rev !== rev)) {
    throw new StateChangeError(MEANWHILE, { status: 409, notChanged: ids });
  }
  const alreadyWaiting = ids.filter(id => state === WAITING && current.get(id).state === WAITING);
  if (alreadyWaiting.length) {
    const are = alreadyWaiting.length > 1 ? 'are' : 'is';
    throw new StateChangeError(`${listTasks(alreadyWaiting)} ${are} already ${WAITING} in DevOps, so your comment was not saved.`, { status: 409, notChanged: ids });
  }

  const changed = [];
  for (const item of items) {
    const from = current.get(item.id).state;
    if (from !== state) {
      const who = await changeAndConfirm(devopsConfig, item, state, comment).catch(error => {
        throw toStateChangeError(error, item.id, changed, ids.filter(id => !changed.includes(id)));
      });
      onChanged({ id: item.id, from, to: state, who });
      changed.push(item.id);
    }
  }
}

module.exports = { WAITING, StateChangeError, setState };
