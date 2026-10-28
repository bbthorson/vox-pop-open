// REQUIRED, and not for a value: importing `@hono/zod-openapi` is what runs
// `extendZodWithOpenApi(z)` and patches `.openapi()` onto `ZodType.prototype`.
// Every `.openapi(...)` call below is a prototype method that does not exist
// until this import has been evaluated.
//
// Without it the module still worked *through the Hono app* — `app.ts` imports
// `@hono/zod-openapi` first, so the patch was already applied by the time this
// file loaded — and blew up everywhere else with
// `TypeError: PostRecordPublicSchema.openapi is not a function`. That is a
// load-order accident, not a design: `antiphony-post-view.ts` and
// `reply-enrichment.ts` are imported by the enrichment sweep and by tests, which
// have no reason to pull in the OpenAPI layer. Declaring the dependency here
// makes this module correct standalone rather than correct-by-coincidence.
import '@hono/zod-openapi';
import { z } from 'zod';

// In Zod 4, schemas do not inherit from ZodType.prototype dynamically;
// properties added to ZodType.prototype after a schema was constructed
// (e.g. schemas imported from shared packages before this module loads)
// are not present unless also attached to the concrete schema prototypes.
const openapiMethod = (z.ZodType.prototype as Record<string, unknown>).openapi;
for (const [k, v] of Object.entries(z)) {
    if (typeof v === 'function' && v.prototype && k.startsWith('Zod') && !k.endsWith('Error')) {
        (v.prototype as Record<string, unknown>).openapi = openapiMethod;
    }
}

import { PostRecordPublicSchema, AudioEmbedSchema, AudioEmbedViewSchema, ViewerStateSchema } from 'shared/types/audio';
import {
    ProfileViewBasicSchema,
    ReplierForOwnerSchema,
    ProfileViewSchema,
    OrganizationViewSchema,
    OrganizationViewPublicSchema,
} from 'shared/types/views';
import {
    ConnectorConfigRecordSchema,
    ConnectorStatusSchema,
    ScreeningRuleRecordSchema,
} from 'shared/types/records';
import { ChannelsResponseSchema } from 'shared/types/channels';

/**
 * Named, reusable OpenAPI components — the schemas that appear in more than one
 * place in the document.
 *
 * ## What this is for
 *
 * `@hono/zod-openapi` inlines a schema at every use site *unless* it carries a
 * refId, which `.openapi('Name')` attaches. Without any, the document had an
 * **empty `components.schemas`** and repeated every shape in full: the twelve
 * most-duplicated objects alone accounted for ~100KB of a ~239KB document, and
 * a generated SDK would mint a fresh anonymous type per occurrence — so the same
 * reply shape would arrive as `Reply`, `Reply1`, `Reply2` … with nothing saying
 * they are one type. That is the real cost; the byte count is a symptom.
 *
 * Registering makes each use site a `$ref`, and — because zod-to-openapi renders
 * `.extend()` of a registered schema as `allOf: [{$ref}, {…}]` — the extension
 * chain (post view → prompt summary / composed reply) becomes visible
 * inheritance rather than three unrelated copies.
 *
 * ## Why the registrations for shared schemas live HERE, not in `packages/shared`
 *
 * `@vox-pop/shared` is consumed by apps/web, apps/public and functions/, none of
 * which serve an OpenAPI document. Naming components is a concern of *this*
 * document, so it is applied at the BFF boundary and the shared package stays
 * unaware. `.openapi()` returns a NEW schema that parses identically to its
 * source, so this is additive: nothing about validation changes.
 *
 * The runtime mechanics that make it work: `.openapi()` is patched onto
 * `ZodType.prototype` by `@hono/zod-openapi`'s `extendZodWithOpenApi`, and the
 * workspace hoists a single `zod`, so schemas built with plain `zod` in
 * `packages/shared` get the method too.
 *
 * ## Adding to this file
 *
 * Register a schema when it is used by more than one route, or nested inside
 * another registered component. A component name is part of the published
 * contract — a generated client turns it into a type name — so renaming one is a
 * breaking change to consumers even when no field moved. Names are PascalCase
 * and match the domain concept, not the variable.
 *
 * Note that registering only the OUTER schema is often enough: a nested schema
 * is then inlined exactly once, inside its parent's component. Register a nested
 * one as well when it also appears standalone somewhere.
 */

// ── Audio post primitives ───────────────────────────────────────────────────
// The three leaves every post view is built from. Registered because
// `AntiphonyPostView` is not the only thing that carries them, and because they
// are the shapes a client most wants a stable name for.

/** The protocol-level post record: title, text, reply refs, labels, timestamps. */
export const PostRecordPublic = PostRecordPublicSchema.openapi('PostRecordPublic');

/** A hydrated audio embed — signed URL, duration, waveform, transcript, stage state. */
export const AudioEmbedView = AudioEmbedViewSchema.openapi('AudioEmbedView');

/**
 * The audio embed as *submitted* — a blob ref, not a signed URL. Deliberately a
 * separate component from `AudioEmbedView`: they are the write and read shapes
 * of the same concept, and collapsing them would tell a client it can post what
 * it just read back.
 */
export const AudioEmbed = AudioEmbedSchema.openapi('AudioEmbed');

/** Per-viewer state on a post (the requesting user's relationship to it). */
export const ViewerState = ViewerStateSchema.openapi('ViewerState');

// ── Identity and org ────────────────────────────────────────────────────────

/**
 * The full profile view. Note this is the *self/owner* tier — the PII-stripped
 * basic shape validates against the same schema, which is why one component
 * covers both and the tiering is enforced in code rather than in the type.
 */
export const ProfileView = ProfileViewSchema.openapi('ProfileView');

/**
 * The public profile tier — what an unauthenticated caller sees.
 *
 * Registered separately rather than as an ancestor of `ProfileView`, and the
 * distinction is worth understanding. In `packages/shared` the four tiers are an
 * `.extend()` chain (basic → detailed → self → the deprecated full view), which
 * WOULD render as `allOf` inheritance had the chain been registered link by link
 * there. Registering at this boundary instead means each named tier carries a
 * full copy of its inherited fields. That is the cost of leaving the shared
 * package unaware of OpenAPI — one extra copy of the basic fields, against four
 * inlined copies before. Registering the intermediate tiers in `shared` is the
 * change that would collapse it further, if the trade is ever worth revisiting.
 */
export const ProfileViewBasic = ProfileViewBasicSchema.openapi('ProfileViewBasic');

/**
 * A reply's author as the composed reply reads return it: the public profile,
 * plus the phone number of a replier with no handle when the viewer owns the prompt.
 * The non-owner (basic) shape validates against it too.
 */
export const ReplierForOwner = ReplierForOwnerSchema.openapi('ReplierForOwner');

/** An organization plus the viewer's membership context. */
export const OrganizationView = OrganizationViewSchema.openapi('OrganizationView');
/**
 * What the two anonymous slug routes return. A separate component rather than a
 * variant of the one above, so the published contract SHOWS that the public
 * surface carries no billing, owner or domain-verification fields — a reader of
 * `/docs` can see the boundary instead of taking it on trust.
 */
export const OrganizationViewPublic = OrganizationViewPublicSchema.openapi('OrganizationViewPublic');

// ── Connectors, screening, channels ─────────────────────────────────────────

/** A connector's stored configuration (settings, secret ref, enabled state). */
export const ConnectorConfigRecord = ConnectorConfigRecordSchema.openapi('ConnectorConfigRecord');

/** A connector's self-reported health, as posted to the ingestion plane. */
export const ConnectorStatus = ConnectorStatusSchema.openapi('ConnectorStatus');

/** One allowlist rule governing who may reach a user. */
export const ScreeningRuleRecord = ScreeningRuleRecordSchema.openapi('ScreeningRuleRecord');

/** The viewer's inbound/outbound channel summary. */
export const ChannelsResponse = ChannelsResponseSchema.openapi('ChannelsResponse');
