// Run: node --test backend/work/folderPaths.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { isInside } = require('./folderPaths');

test('a path is inside a folder in every way of writing it, but not in a folder with a longer name', () => {
  for (const value of ['C:/work/Api', 'c:\\Work\\API\\', '/c/work/Api/src', 'C:\\work\\Api\\src\\a.cs']) assert.equal(isInside(value, 'C:/work/Api'), true, value);
  for (const value of ['C:/work/Api2', 'C:/work/Api2/src', 'C:/work', 'H:/work/Api', '']) assert.equal(isInside(value, 'C:/work/Api'), false, value);
});
