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
 * ## What the BFF relies on today
 *
 * Very little. Vox Pop **stores no URIs**: Postgres keys everything by post id
 * (the rkey), and Antiphony mints every production URI. The BFF only reads a
 * post id back out of a URI Antiphony handed it, and that is the last path
 * segment in both formats. The builders below are used by the dev/test stub
 * (`antiphony-stub.ts`) and by future org work (`specs/organizations.md` § 5).
 *
 * Out of scope here: `packages/bff-client/antiphony-view-adapter.ts`,
 * `apps/mobile/src/services/reply-wire.ts` and `apps/embed/src/App.tsx` each
 * keep their own last-segment parse, because they mirror the wire shape rather
 * than importing the BFF. Those copies are also format-independent.
 */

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
    return `at:space/${authority}/${space.type}/${space.skey}`;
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
    return `${spaceUri(authority, space)}/${author}/${collection}/${rkey}`;
}
