import { z } from 'zod';
// Registered variants: importing this module is also what patches `.openapi()`
// onto the schemas below (see its header).
import { AudioEmbedView, PostRecordPublic } from './openapi-components.js';

/**
 * What an ANONYMOUS caller of the embed's two reads is promised, as a schema.
 *
 * ## Why these exist beside the internal schemas
 *
 * `getPrompt` and `getPublicProfile` are in the public contract
 * (`openapi.public.json`), and their routes declare the internal response
 * schemas: `AntiphonyPromptSummary` with a full `ProfileView` author, and
 * `ProfileViewBasic`. Those are honest for first-party callers and wrong as a
 * promise to an outside one. `ProfileView` lists `phoneNumber`, so
 * the published contract said a stranger's prompt read might carry them. It
 * never did: `resolvePromptAuthors` always projects the author to the basic
 * tier. A partner's security reviewer reads the contract, not the code.
 *
 * These schemas are that promise. Each route names one with
 * `x-voxpop-public-response` and `buildPublicOpenApi` (`./public-openapi.ts`)
 * puts it in place of the route's own `data` schema in the public document
 * only. The route, its handler and the internal document are unchanged.
 *
 * ## Fewer fields than the wire, on purpose
 *
 * A response can carry fields these schemas leave out. A contract is what a
 * caller may rely on, and leaving a field out promises nothing about it, so it
 * can be removed later without a breaking change. That is the point for each
 * one left out:
 *
 *   - `viewer` on the prompt. For a caller with no credential it is always the
 *     signed-out state, and its `canReply: false` reads as "cannot reply" to a
 *     widget that replies through `uploadPendingAudio` anyway.
 *   - `stats`, `isVerified` and `createdAt` on a profile. Nothing writes the
 *     `stats_*` columns, so the counts are zeros or a frozen import, and no
 *     public page shows account age or a verified mark. `badges` is never
 *     emitted at all.
 *
 * `prompts.test.ts` and `users-public.test.ts` pin the anonymous response
 * against these schemas plus exactly that list, so a new field reaching an
 * anonymous caller fails a test instead of shipping unreviewed.
 *
 * Plain ISO strings for timestamps, not the shared `TimestampSchema`: that one
 * is a parser (string or `Date` in, `Date` out), not a description of what is
 * sent. On this wire a timestamp is always `Date#toJSON()`.
 */

/** A person's public profile: only what they chose to show. */
export const ProfileViewPublic = z
    .object({
        id: z.string().openapi({ description: "The person's id. A prompt's `authorId` is this value." }),
        handle: z.string().nullable().optional().openapi({
            description: 'Their handle, without the `@`. Absent or `null` for someone who has not chosen one.',
        }),
        displayName: z.string().nullable().optional(),
        avatarUrl: z.string().nullable().optional(),
        bio: z.string().nullable().optional(),
        website: z.string().nullable().optional(),
        links: z.array(z.object({ label: z.string(), url: z.string() })).optional(),
        bluesky: z
            .object({ handle: z.string(), did: z.string() })
            .optional()
            .openapi({ description: 'Their Bluesky account. Present only when they chose to show it.' }),
    })
    .openapi('ProfileViewPublic', {
        description: 'A public profile. Email, phone number and account settings are never included.',
    });

/** One prompt, as a caller with no credential reads it. */
export const PromptViewPublic = z
    .object({
        uri: z.string(),
        cid: z.string(),
        kind: z.literal('prompt'),
        authorId: z.string().openapi({ description: "The asker's id: `author.id`." }),
        authorDid: z.string().optional().openapi({
            description:
                "The asker's AT Protocol DID. Present only when they chose to show their Bluesky account on their profile.",
        }),
        record: PostRecordPublic,
        embed: AudioEmbedView.optional(),
        author: ProfileViewPublic,
        replyCount: z.number().int().min(0),
        lastReplyAt: z.iso.datetime().optional().openapi({ description: 'When the latest reply arrived.' }),
        status: z.literal('live').openapi({
            description: 'Always `live`: a closed prompt is a `404` to anyone but its author.',
        }),
        organization: z
            .object({ id: z.string(), name: z.string(), slug: z.string() })
            .optional()
            .openapi({
                description:
                    "Present when the prompt belongs to an organization. Every member of that organization hears this " +
                    "prompt's replies, so a page that takes a reply should say so (\"Your reply goes to <name>'s team\").",
            }),
        visibility: z.enum(['public', 'unlisted']).openapi({
            description:
                "`unlisted` when the asker keeps this prompt off their public profile. It is still open to anyone " +
                'with its link, and still takes replies. A page that shows it should ask search engines not to index it.',
        }),
        blueskyPost: z
            .object({
                postUri: z.string(),
                postCid: z.string(),
                replyUri: z.string(),
                replyCid: z.string(),
                did: z.string(),
                postedAt: z.string(),
                showReplies: z.boolean(),
            })
            .optional()
            .openapi({
                description:
                    'The asker’s Bluesky two-post thread for this prompt, when posted.',
            }),
    })
    .openapi('PromptViewPublic');
