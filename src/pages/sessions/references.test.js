import {
  chipTextOf, describeGuess, describeReference, fillTemplate, guessReference, isWindowsPath, lastPartOf, samePath, shortenPath,
} from './references';

const DEVOPS = {
  workItemUrl: 'https://dev.azure.com/org/Project/_workitems/edit/{id}',
  pullRequestUrl: 'https://dev.azure.com/org/Project/_git/{repo}/pullrequest/{id}',
};

test('shortens paths of Windows and Linux in their own way of writing', () => {
  expect(shortenPath('C:\\Users\\me\\Sources\\RestApi3')).toBe('C:\\…\\RestApi3');
  expect(shortenPath('C:/Users/me/Sources/RestApi3')).toBe('C:/…/RestApi3');
  expect(shortenPath('/home/me/src/llm-tools')).toBe('/home/…/llm-tools');
  expect(shortenPath('\\\\server\\share\\team\\notes')).toBe('\\\\server\\…\\notes');
  expect(shortenPath('C:\\Sources')).toBe('C:\\Sources');
  expect(shortenPath('/home/me')).toBe('/home/me');
  expect(shortenPath('C:\\Sources\\RestApi3')).toBe('C:\\Sources\\RestApi3');
});

test('the last part of a path, and roots as they are', () => {
  expect(lastPartOf('C:\\Sources\\RestApi3\\')).toBe('RestApi3');
  expect(lastPartOf('/home/me/src/app')).toBe('app');
  expect(lastPartOf('C:\\')).toBe('C:\\');
  expect(lastPartOf('/')).toBe('/');
});

test('compares paths without case only on Windows', () => {
  expect(samePath('C:\\Sources\\RestApi3', 'c:/sources/restapi3/')).toBe(true);
  expect(samePath('/home/me/App', '/home/me/app')).toBe(false);
  expect(samePath('/home/me/app/', '/home/me/app')).toBe(true);
  expect(isWindowsPath('D:')).toBe(true);
  expect(isWindowsPath('/d/work')).toBe(false);
});

test('guesses what a typed reference is, as the backend recognises it', () => {
  expect(guessReference('4351')).toEqual({ kind: 'task', value: '4351' });
  expect(guessReference(' #4351 ')).toEqual({ kind: 'task', value: '4351' });
  expect(guessReference('!2960')).toEqual({ kind: 'pullRequest', value: '2960' });
  expect(guessReference('PR 2960')).toEqual({ kind: 'pullRequest', value: '2960' });
  expect(guessReference('https://dev.azure.com/org/P/_git/RestApi/pullrequest/2960?_a=files')).toEqual({ kind: 'pullRequest', value: '2960' });
  expect(guessReference('https://github.com/me/app/pull/12')).toEqual({ kind: 'pullRequest', value: '12' });
  expect(guessReference('https://example.com/docs')).toEqual({ kind: 'url', value: 'https://example.com/docs' });
  expect(guessReference('C:\\Sources\\RestApi3')).toEqual({ kind: 'path', value: 'C:\\Sources\\RestApi3' });
  expect(guessReference('/home/me/src')).toEqual({ kind: 'path', value: '/home/me/src' });
  expect(guessReference('~/notes.md')).toEqual({ kind: 'path', value: '~/notes.md' });
  expect(guessReference('fix/job-permissions')).toEqual({ kind: 'branch', value: 'fix/job-permissions' });
  expect(guessReference('  ')).toBeNull();
  expect(describeGuess(guessReference('4351'))).toBe('Will be added as: DevOps task 4351');
});

test('shows each kind of reference with its link', () => {
  expect(describeReference({ kind: 'task', value: '4351' }, DEVOPS)).toMatchObject({
    kindName: 'DevOps', text: '4351', href: 'https://dev.azure.com/org/Project/_workitems/edit/4351',
  });
  expect(describeReference({ kind: 'pullRequest', value: '2960', repo: 'RestApi' }, DEVOPS)).toMatchObject({
    kindName: 'PR', text: '2960', extra: 'in RestApi', href: 'https://dev.azure.com/org/Project/_git/RestApi/pullrequest/2960',
  });
  // Without the repo the address of a PR cannot be made
  expect(describeReference({ kind: 'pullRequest', value: '2960' }, DEVOPS).href).toBeNull();
  expect(describeReference({ kind: 'task', value: '4351' }, null).href).toBeNull();
  expect(describeReference({ kind: 'folder', value: '/home/me/src/llm-tools' }, DEVOPS)).toMatchObject({
    kindName: 'Folder', text: '/home/…/llm-tools', title: '/home/me/src/llm-tools', isPath: true,
  });
  expect(describeReference({ kind: 'branch', value: 'fix/x', repo: 'RestApi' }, DEVOPS)).toMatchObject({ kindName: 'Branch', text: 'fix/x', extra: 'in RestApi' });
  expect(describeReference({ kind: 'url', value: 'https://example.com/a/b' }, DEVOPS)).toMatchObject({ text: 'example.com/a/b', href: 'https://example.com/a/b' });
});

test('chip texts are short', () => {
  expect(chipTextOf({ kind: 'task', value: '4351' })).toBe('DevOps 4351');
  expect(chipTextOf({ kind: 'pullRequest', value: '2960' })).toBe('PR 2960');
  expect(chipTextOf({ kind: 'folder', value: 'C:\\Users\\me\\Sources\\RestApi3' })).toBe('C:\\…\\RestApi3');
  expect(fillTemplate('https://x/{id}', { id: 'a b' })).toBe('https://x/a%20b');
});
