import { z } from 'zod';
// Imported, not fetched: the reference renders the spec committed in the SAME
// commit this app was built from, so `/developers` can never describe a route
// the deployed API does not have yet. The file is regenerated and CI-checked
// in apps/vox-pop-api (`npm run openapi -w @vox-pop/api`); this app only reads
// it. Every page that imports it is prerendered, so the document is read at
// build time and served as static files.
import rawPublicSpec from '../../../../vox-pop-api/openapi.public.json';

/**
 * The slice of `openapi.public.json` the guides depend on. Deliberately
 * partial (`looseObject`), because the reference page passes the whole document
 * to Scalar untouched and other sessions may add fields to it; this only
 * asserts the parts the guide copy is written against.
 */
const PublicSpecSchema = z.looseObject({
  openapi: z.string(),
  info: z.looseObject({ title: z.string(), version: z.string() }),
  servers: z.array(z.looseObject({ url: z.string() })).min(1),
  paths: z.record(z.string(), z.record(z.string(), z.unknown())),
});

/** The public OpenAPI document, validated once at module load. */
export const publicSpec = PublicSpecSchema.parse(rawPublicSpec);

/**
 * The API origin used in every code sample, from the spec's own `servers`
 * entry, so the guides and the reference name the same host.
 */
export const apiBaseUrl = publicSpec.servers[0].url.replace(/\/+$/, '');

/** The contract version, shown next to the "Preview" mark. */
export const specVersion = publicSpec.info.version;

/** True when the public document declares `method path`. */
export function hasPublicOperation(method: string, path: string): boolean {
  return Boolean(publicSpec.paths[path]?.[method.toLowerCase()]);
}

/** Where the reference page and the download link find the document. */
export const PUBLIC_SPEC_PATH = '/developers/openapi.json';

/**
 * A link into the Scalar reference for one operation: `#tag/<tag>/<METHOD><path>`,
 * the hash Scalar writes when you open the operation in its own sidebar. The
 * method is UPPERCASE: a lowercase one is an anchor Scalar does not recognise,
 * and it silently opens the reference at the top instead. That shipped once;
 * every link from the guides landed on the introduction. The tag comes from the
 * spec, so a re-tagged operation moves its link with it.
 *
 * Throws for an operation the public spec does not declare, so a guide cannot
 * link to an entry that is not there (the page fails to build instead).
 */
export function referenceHref(method: string, path: string): string {
  const op = publicSpec.paths[path]?.[method.toLowerCase()] as { tags?: unknown } | undefined;
  if (!op) throw new Error(`No public operation ${method.toUpperCase()} ${path}`);
  const tag = Array.isArray(op.tags) && typeof op.tags[0] === 'string' ? op.tags[0] : 'default';
  const slug = tag.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `/developers/reference#tag/${slug}/${method.toUpperCase()}${path}`;
}
