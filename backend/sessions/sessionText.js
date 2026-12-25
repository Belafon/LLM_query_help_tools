#!/usr/bin/env node
// Prints a Claude session as readable text, or the whole library of sessions. Sessions started from the Sessions page
// run it to read related sessions. Works on Windows and Linux.
//
//   node backend/sessions/sessionText.js <sessionId> [--all] [--find <text>]
//   node backend/sessions/sessionText.js --library
//
// Without --all it prints the newest 40 000 characters. The Claude folder is CLAUDE_CONFIG_DIR or ~/.claude.
const path = require('path');
const { createTranscriptReader, claudeConfigDir } = require('../work/claudeSessions');
const { cockpitDir } = require('../taskStatus/workspaces');
const { readLibrary, childrenOf, sortFolders, folderOfSession } = require('./library');
const { findTranscript, readTranscriptText, formatTranscript, describeTime } = require('./transcriptText');

const USAGE = `Usage:
  node sessionText.js <sessionId> [--all] [--find <text>]   what the user asked and what Claude answered
  node sessionText.js --library                             the folders of the library with their sessions`;

function readArguments(argv) {
  const options = { sessionId: null, all: false, find: null, library: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--all') options.all = true;
    else if (argument === '--library') options.library = true;
    else if (argument === '--find') {
      options.find = argv[index + 1];
      index += 1;
      if (!options.find) throw new Error('--find needs a text.');
    } else if (argument.startsWith('--')) throw new Error(`${argument} is not known.`);
    else if (!options.sessionId) options.sessionId = argument;
    else throw new Error('Give one session id.');
  }
  if (!options.library && !options.sessionId) throw new Error('Give a session id or --library.');
  return options;
}

const newestFirst = (a, b) => String(b.lastActivityAt || '').localeCompare(String(a.lastActivityAt || ''));

// The folder tree with descriptions, references and the sessions of each folder (title, about line, id)
function formatLibrary(library, sessions) {
  const lines = ['The library of Claude sessions. Each session: last activity, title, about line, id.', ''];
  const byFolder = new Map();
  for (const session of [...sessions].sort(newestFirst)) {
    const folderId = folderOfSession(library, session.id);
    byFolder.set(folderId, [...(byFolder.get(folderId) || []), session]);
  }
  const describeSession = (session, indent) => {
    const entry = library.sessions[session.id] || {};
    return `${indent}- ${describeTime(session.lastActivityAt).slice(0, 10)} "${session.title}"${entry.about ? `: ${entry.about}` : ''} (id ${session.id})`;
  };
  const visit = (parentId, depth) => {
    for (const folder of sortFolders(childrenOf(library, parentId))) {
      const indent = '  '.repeat(depth);
      const done = folder.doneAt ? ` (done ${describeTime(folder.doneAt).slice(0, 10)})` : '';
      lines.push(`${indent}${folder.name}${done}${folder.description ? ` — ${folder.description}` : ''}`);
      if (folder.references.length) {
        lines.push(`${indent}  References: ${folder.references.map(({ kind, value, repo }) => `${kind} ${value}${repo ? ` in ${repo}` : ''}`).join(', ')}`);
      }
      (byFolder.get(folder.id) || []).forEach(session => lines.push(describeSession(session, `${indent}  `)));
      if (depth < 10) visit(folder.id, depth + 1);
    }
  };
  visit(null, 0);
  const unsorted = byFolder.get(null) || [];
  if (unsorted.length) {
    lines.push('', `Not sorted yet (${unsorted.length}):`);
    unsorted.forEach(session => lines.push(describeSession(session, '  ')));
  }
  return `${lines.join('\n')}\n`;
}

async function printSession({ sessionId, all, find }, projectsDir) {
  const { filePath, problem } = await findTranscript(sessionId, projectsDir);
  if (problem) throw new Error(problem);
  const id = path.basename(filePath, '.jsonl');
  return formatTranscript(id, await readTranscriptText(filePath), { all, find });
}

async function printLibrary(projectsDir, libraryCockpitDir) {
  const library = readLibrary(libraryCockpitDir);
  const { sessions } = await createTranscriptReader(projectsDir)(null);
  return formatLibrary(library, sessions);
}

async function main(argv) {
  const options = readArguments(argv);
  const projectsDir = path.join(claudeConfigDir(), 'projects');
  return options.library ? printLibrary(projectsDir, cockpitDir()) : printSession(options, projectsDir);
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then(text => process.stdout.write(text))
    .catch(error => {
      process.stderr.write(`${error.message}\n\n${USAGE}\n`);
      process.exitCode = 1;
    });
}

module.exports = { main, formatLibrary, readArguments };
