// Run: node --test backend/localAccess.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { isAllowedRequest } = require('./localAccess');

const isAllowed = headers => isAllowedRequest({ headers: { host: 'localhost:3456', ...headers } });

test('local tools and the own page are allowed', () => {
  assert.equal(isAllowed({}), true);
  assert.equal(isAllowed({ host: '127.0.0.1:3456' }), true);
  assert.equal(isAllowed({ origin: 'http://localhost:3000', 'sec-fetch-site': 'same-site' }), true);
});

test('other websites are refused', () => {
  assert.equal(isAllowed({ origin: 'https://evil.example' }), false);
  assert.equal(isAllowed({ origin: 'null' }), false);
  assert.equal(isAllowed({ host: 'evil.example:3456' }), false);
  // An image on another website sends no Origin
  assert.equal(isAllowed({ 'sec-fetch-site': 'cross-site' }), false);
});
