/**
 * The one place the BFF builds or takes apart an atproto URI.
 *
 * ## Why this module exists
 *
 * Space URIs changed form in the atproto Spaces alpha of 2026-11-24, and
 * Antiphony switched with them in contract 0.11.0 (`@antiphony/shared` 0.16.0):
 *
 *     at:space/<authority>/<type>/<skey>/<author>/<collection>/<rkey>    since 2026-11-24
 *     at://<authority>/space/<type>/<skey>/<author>/<collection>/<rkey>  alpha-era, refused now
 *
 * Public URIs, such as a prompt's `at://{did}/dev.antiphony.audio.post/{rkey}`,
 * keep `at://`. Every build and parse in the BFF goes through here, so a format
 * change touches only this file. Don't write a new `` `at://${…}` `` template or
 * a `uri.slice(uri.lastIndexOf('/') + 1)` anywhere else in the BFF.
 *
 * Space URIs are spelled by `@bbthorson/atproto-cf-auth/spaces`, which every app of
 * ours that uses spaces shares. It throws on a part that isn't valid (an authority
 * that isn't a DID, say) instead of building a broken URI.
 *
 * ## What the BFF relies on today
 *
 * For personal prompts, very little: Postgres keys everything by post id (the
 * rkey), Antiphony mints the URIs, and the BFF only reads the post id back out,
 * which is the last path segment in both formats.
 *
 * Content on an org's group host is different. The BFF builds those reply-space
 * URIs itself (`atmosphere-groups/client.ts`), and `org_prompts`,
 * `org_remote_replies` and queued removals **store** them. A format change would
 * have to migrate those rows. The builders also serve the dev/test stub
 * (`antiphony-stub.ts`).
 *
 * Out of scope here: `packages/bff-client/antiphony-view-adapter.ts`,
 * `apps/mobile/src/services/reply-wire.ts` and `apps/embed/src/App.tsx` each
 * keep their own last-segment parse, because they mirror the wire shape rather
 * than importing the BFF. Those copies are also format-independent.
 */

import * as spaces from '@bbthorson/atproto-cf-auth/spaces';
import { SPACE_NSID } from 'shared/nsid';
import type { SpaceKey } from 'shared/types/spaces';

/**
 * Recover a post id (rkey) from a post's URI: the last path segment. This holds
 * for a public URI and for a space record URI, in either space form. It
 * matches Antiphony's own `postIdFromUri`.
 */
export function postIdFromUri(uri: string): string {
    return uri.slice(uri.lastIndexOf('/') + 1);
}

/** A public record's URI: `at://{authority}/{collection}/{rkey}`. */
export function publicRecordUri(authority: string, collection: string, rkey: string): string {
    return `at://${authority}/${collection}/${rkey}`;
}

/** A space's URI: `at:space/{authority}/{type}/{skey}`. */
export function spaceUri(authority: string, space: SpaceKey): string {
    return spaces.spaceUri({ authority, type: space.type, key: space.skey });
}

/**
 * A record's URI inside a space:
 * `at:space/{authority}/{type}/{skey}/{author}/{collection}/{rkey}`.
 * For a reply, the author segment is the authority's DID, never the replier's
 * (`specs/organizations.md` § 5, "Reply spaces").
 */
export function spaceRecordUri(
    authority: string,
    space: SpaceKey,
    author: string,
    collection: string,
    rkey: string,
): string {
    return spaces.spaceRecordUri({ authority, type: space.type, key: space.skey, author, collection, rkey });
}

/**
 * Whether a post lives in a private prompt's space: the prompt itself, or the
 * reply to it, which Antiphony always places in the prompt's space.
 *
 * Looks for the space type anywhere in the path rather than parsing the URI
 * strictly, so a form this module doesn't know (the alpha-era `at://…/space/…`,
 * or the next one) still reads as private. Nothing else in a post's URI can
 * equal the type: the other segments are a DID, record keys and a record NSID.
 */
export function isPrivatePostUri(uri: string): boolean {
    return uri.split('/').includes(SPACE_NSID.Private);
}
