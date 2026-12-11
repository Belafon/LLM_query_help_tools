// Reads and changes the small JSON files of the cockpit. The app, the hooks and the command task-status can write at the same time.
// Synchronous, because the hooks need it and a change takes only a few milliseconds.
const fs = require('fs');
const path = require('path');

const LOCK_IS_ABANDONED_MS = 5000;
const WAIT_FOR_LOCK_MS = 2000;
const IS_BUSY = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY']);

// A missing file is normal. A damaged one is an error, so that nothing is decided or written from half of the data.
function readJson(filePath) {
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  return JSON.parse(content.replace(/^﻿/, ''));
}

function sleep(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

// Windows refuses to create or replace a file for a moment while another process has it open
function retryWhileBusy(action, onBusy = () => {}) {
  const deadline = Date.now() + WAIT_FOR_LOCK_MS;
  for (;;) {
    try {
      return action();
    } catch (error) {
      if (!IS_BUSY.has(error.code) || Date.now() > deadline) throw error;
      onBusy();
      sleep(10);
    }
  }
}

function removeAbandonedLock(lockFile) {
  const lock = fs.statSync(lockFile, { throwIfNoEntry: false });
  if (lock && Date.now() - lock.mtimeMs > LOCK_IS_ABANDONED_MS) fs.rmSync(lockFile, { force: true });
}

function withLock(filePath, action) {
  const lockFile = `${filePath}.lock`;
  retryWhileBusy(() => fs.closeSync(fs.openSync(lockFile, 'wx')), () => removeAbandonedLock(lockFile));
  try {
    return action();
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
}

// Replaces the whole file. Only for files with a single writer, or inside the lock.
function writeJson(filePath, content) {
  const temporaryFile = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryFile, `${JSON.stringify(content, null, 2)}\n`);
  retryWhileBusy(() => fs.renameSync(temporaryFile, filePath));
}

function readForChange(filePath) {
  let content;
  try {
    content = readJson(filePath);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (content === null) return {};
  if (typeof content === 'object' && !Array.isArray(content)) return content;
  throw new Error(`The file ${path.basename(filePath)} is damaged, so nothing was saved. Repair it first.`);
}

// `change` modifies the content of the file. When it throws, or changes nothing, the file stays as it is.
function changeJson(filePath, change) {
  return withLock(filePath, () => {
    const content = readForChange(filePath);
    const before = JSON.stringify(content);
    const result = change(content);
    if (JSON.stringify(content) !== before) writeJson(filePath, content);
    return result;
  });
}

module.exports = { readJson, writeJson, changeJson };
