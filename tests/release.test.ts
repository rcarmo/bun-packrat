import { expect, test } from 'bun:test';
import { releaseTags } from '../scripts/release-tags.js';

test('a release candidate cannot claim a stable image alias', () => {
  expect(releaseTags('v0.4.0-rc.1', '0.4.0-rc.1')).toEqual({
    version: '0.4.0-rc.1', stable: false, tags: ['0.4.0-rc.1'],
  });
});

test('a matching stable release claims the full and stable image tags', () => {
  expect(releaseTags('v0.4.0', '0.4.0').tags).toEqual(['0.4.0', '0.4', '0', 'latest']);
});

test('the publishing gate fails for a mismatch or invalid tag', () => {
  expect(() => releaseTags('v0.4.0', '0.4.0-rc.1')).toThrow('does not match');
  for (const tag of ['v0.4.0-rc.01', 'v0.4', 'v0.4.0+build', 'v00.4.0', 'v0.4.0\nlatest']) {
    expect(() => releaseTags(tag, tag.slice(1))).toThrow('Expected');
  }
});
