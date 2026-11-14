/**
 * The one place the BFF builds or takes apart an atproto URI.
 *
 * ## Why this module exists
 *
 * The **space** URI format may change before the Spaces public beta
 * (2026-12-01): the protocol team is weighing
 *
 *     at:space/<authority>/<type>/<skey>/<author>/<collection>/<rkey>
 *
 * in place of today's
 *
 *     at://<authority>/space/<type>/<skey>/<author>/<collection>/<rkey>
 *
 * (decided after the IETF meeting the week of 2026-11-16; see
 * https://discourse.atmosphere.community/t/combined-uri-syntax-proposal-at-public-and-at-space/1393).
 * Public URIs, such as a prompt's `at://{did}/dev.antiphony.audio.post/{rkey}`,
 * keep `at://` either way.
 *
 * Every build and parse goes through here, so if the format changes, only this
 * file changes. Don't write a new `` `at://${…}` `` template or a
 * `uri.slice(uri.lastIndexOf('/') + 1)` anywhere else in the BFF.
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
 * for a public URI and for a space record URI in either the current or the
 * proposed format. It matches Antiphony's own `postIdFromUri`.
 */
export function postIdFromUri(uri: string): string {
    return uri.slice(uri.lastIndexOf('/') + 1);
}

/** A public record's URI: `at://{authority}/{collection}/{rkey}`. */
export function publicRecordUri(authority: string, collection: string, rkey: string): string {
    return `at://${authority}/${collection}/${rkey}`;
}

/** A space's URI: `at://{authority}/space/{type}/{skey}`. */
export function spaceUri(authority: string, space: SpaceKey): string {
    return `at://${authority}/space/${space.type}/${space.skey}`;
}

/**
 * A record's URI inside a space:
 * `at://{authority}/space/{type}/{skey}/{author}/{collection}/{rkey}`.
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
