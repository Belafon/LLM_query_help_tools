// What review sessions wrote at their end, one file per PR, so that the Reviews page knows that Claude reviewed it.
// A session writes only the file of its own PR, so sessions that run at the same time do not overwrite each other.
const fs = require('fs');
const path = require('path');

const FOLDER = 'results';
const FILE_NAME = /^pr-(\d+)\.json$/;

const resultFileOf = (reviewsDir, pullRequestId) => path.join(reviewsDir, FOLDER, `pr-${pullRequestId}.json`);

/**
 * { results: { [pullRequestId]: result }, problems }. Each result gets "savedAt", the time of its file in milliseconds,
 * because a session does not know the exact time. A broken file is left out and named in "problems".
 */
function readReviewResults(reviewsDir) {
  const folder = path.join(reviewsDir, FOLDER);
  let names;
  try {
    names = fs.readdirSync(folder).filter(name => FILE_NAME.test(name));
  } catch {
    return { results: {}, problems: [] };
  }
  const results = {};
  const problems = [];
  for (const name of names) {
    const file = path.join(folder, name);
    try {
      const result = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
      results[Number(name.match(FILE_NAME)[1])] = { ...result, savedAt: fs.statSync(file).mtimeMs };
    } catch {
      problems.push(`user_data/reviews/${FOLDER}/${name} cannot be read, so Claude's review of that PR is missing.`);
    }
  }
  return { results, problems };
}

module.exports = { readReviewResults, resultFileOf };
