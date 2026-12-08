// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { API_ROUTES, developerGuides, developerReference } from './developers';
import { apiBaseUrl, hasPublicOperation, publicSpec, referenceHref } from '@/lib/developers/public-spec';

/**
 * The `/developers` guides are prose written against the public OpenAPI
 * document. These keep the two from drifting apart silently.
 */
describe('developers docs', () => {
  it('names only routes the public spec declares', () => {
    // A renamed or removed public route must fail here, not leave a guide
    // telling outside developers to call an endpoint that 404s.
    for (const [name, [method, path]] of Object.entries(API_ROUTES)) {
      expect(hasPublicOperation(method, path), `${name}: ${method.toUpperCase()} ${path}`).toBe(true);
    }
  });

  it('links each named route to its reference entry', () => {
    expect(referenceHref('get', '/api/v1/prompts/{postId}')).toBe(
      '/developers/reference#tag/prompts/GET/api/v1/prompts/{postId}',
    );
    for (const [method, path] of Object.values(API_ROUTES)) {
      expect(referenceHref(method, path)).toMatch(/^\/developers\/reference#tag\/[a-z0-9-]+\/(GET|POST)\/api\/v1\//);
    }
    expect(() => referenceHref('get', '/api/v1/not-public')).toThrow();
  });

  it('takes the code samples\' API origin from the spec, over https', () => {
    expect(apiBaseUrl).toMatch(/^https:\/\/[^/]+$/);
  });

  it('is still a pre-1.0 contract, matching the PREVIEW mark', () => {
    // Every page carries the PREVIEW mark. If the contract reaches 1.0, that
    // mark and this test both need a deliberate decision.
    expect(publicSpec.info.version).toMatch(/^0\./);
  });

  it('has a page for every guide in the contents listing', () => {
    const pages = Object.keys(import.meta.glob('../pages/developers/*.astro'));
    for (const page of [...developerGuides, developerReference]) {
      expect(pages, page.slug).toContain(`../pages/developers/${page.slug}.astro`);
    }
  });
});
