// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { isSafeRedirectPath } from './safe-redirect';

const ORIGIN = 'https://inbox.voxpop.audio';

describe('isSafeRedirectPath', () => {
  it.each(['/', '/prompts', '/prompts/abc?tab=replies#top', '/settings/profile'])('accepts the path %s', (path) => {
    expect(isSafeRedirectPath(path, ORIGIN)).toBe(true);
  });

  it.each([
    ['a tab between the slashes (decoded /%09/evil.example)', decodeURIComponent('/%09/evil.example')],
    ['a newline between the slashes', decodeURIComponent('/%0A/evil.example')],
    ['a carriage return between the slashes', decodeURIComponent('/%0D/evil.example')],
    ['a tab later in the path', '/ok\t'],
    ['a protocol-relative URL', '//evil.example'],
    ['a backslash after the slash', '/\\evil.example'],
    ['a backslash later in the path', '/a\\b'],
    ['an absolute https URL', 'https://evil.example'],
    ['a javascript: URL', 'javascript:alert(1)'],
    ['a relative path with no leading slash', 'evil.example'],
    ['an empty string', ''],
  ])('rejects %s', (_label, value) => {
    expect(isSafeRedirectPath(value, ORIGIN)).toBe(false);
  });

  it('rejects null and undefined', () => {
    expect(isSafeRedirectPath(null, ORIGIN)).toBe(false);
    expect(isSafeRedirectPath(undefined, ORIGIN)).toBe(false);
  });
});
