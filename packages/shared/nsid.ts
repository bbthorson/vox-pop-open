/**
 * AT Protocol Namespaced Identifiers (NSIDs) for Vox Pop record types.
 *
 * NSIDs are the canonical way to identify record types in AT Protocol.
 * This mapping connects AT Protocol NSIDs to Vox Pop storage collection names,
 * creating a single source of truth for the relationship.
 *
 * @see https://atproto.com/specs/nsid
 */

export const NSID = {
    // Legacy Vox Pop record types (deprecated; removed in Stream 4).
    Prompt: 'com.voxpop.audio.prompt',
    Reply: 'com.voxpop.audio.reply',
    Profile: 'com.voxpop.actor.profile',
    // Antiphony canonical record types (dev.antiphony.*). Added additively in
    // Stream 1; the lexicons live upstream in bbthorson/antiphony (see
    // packages/shared/types/audio.ts for the re-exported contract).
    AudioPost: 'dev.antiphony.audio.post',
    AudioTranscript: 'dev.antiphony.audio.transcript',
    ActorProfile: 'dev.antiphony.actor.profile',
} as const;

export type NsidValue = typeof NSID[keyof typeof NSID];

/**
 * Antiphony embed NSIDs. Embeds live inline on a post's `embed` field, not in
 * their own collection — kept out of `NSID`/`COLLECTIONS`.
 */
export const EMBED_NSID = {
    Audio: 'dev.antiphony.embed.audio',
    RecordWithAudio: 'dev.antiphony.embed.recordWithAudio',
} as const;

/**
 * Maps AT Protocol record-type NSIDs to storage collection (table) names.
 * When migrating to a PDS, this mapping becomes the adapter layer.
 *
 * Note: `dev.antiphony.actor.profile` and the legacy `com.voxpop.actor.profile`
 * both map to `users`. `nsidForCollection('users')` returns the legacy NSID
 * (listed first) — preserving today's reverse-lookup behavior until Stream 4
 * removes the legacy entry.
 */
export const COLLECTIONS: Record<NsidValue, string> = {
    [NSID.Prompt]: 'prompts',
    [NSID.Reply]: 'replies',
    [NSID.Profile]: 'users',
    // Antiphony: one post collection + the transcript enrichment namespace.
    [NSID.AudioPost]: 'posts',
    [NSID.AudioTranscript]: 'audio_transcripts',
    [NSID.ActorProfile]: 'users',
};

/**
 * Reverse lookup: get the NSID for a storage collection name.
 */
export function nsidForCollection(collection: string): NsidValue | undefined {
    const entries = Object.entries(COLLECTIONS) as [NsidValue, string][];
    const match = entries.find(([, col]) => col === collection);
    return match?.[0];
}

/**
 * Space types Vox Pop names on Antiphony. A space is the triple
 * (authority DID, space type, skey); these are the middle part.
 *
 * Rooted at `audio.voxpop`, the reverse of `voxpop.audio`, not the legacy
 * `com.voxpop` root, which names a domain Vox Pop doesn't control
 * (`specs/organizations.md` § 5).
 */
export const SPACE_NSID = {
    /** One per prompt, keyed by the prompt's rkey: where its replies live. */
    Replies: 'audio.voxpop.space.replies',
    /**
     * One per private prompt, with a random key: the prompt and its reply both
     * live in it. The BFF hides every post in this space type unless a caller
     * asks for it (`apps/vox-pop-api/src/lib/antiphony-client.ts`).
     */
    Private: 'audio.voxpop.space.private',
} as const;

/**
 * Antiphony's XRPC method NSIDs (`dev.antiphony.audio.*`,
 * `dev.antiphony.tenant.*`) — **re-exported from `@antiphony/shared`**, not
 * restated. These name upstream's methods, so the list is upstream's to grow;
 * the record-type constants above stay local because they mix in Vox Pop's own
 * `com.voxpop.*` types.
 */
export { XRPC_NSID, type XrpcNsidValue } from '@antiphony/shared/nsid';
