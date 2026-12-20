/**
 * The shape `prompt_app_state` reads back as, independent of where it is
 * stored.
 *
 * Lifted out of `adapters/outbound/firebase/prompt-app-state.ts` when the
 * Postgres binding landed (`specs/future/cloudflare-migration.md` § 6, Wave 1),
 * so that the two implementations cannot drift into agreeing structurally while
 * meaning different things. It is a type-only port — the operations are plain
 * exported functions on each binding rather than an interface, because there is
 * no third implementation coming and an object would only add a level of
 * indirection to `bindings.ts`.
 */

/**
 * App-layer lifecycle. `archived` = hidden from the owner's default list and
 * closed to new replies; the Antiphony post itself is untouched.
 *
 * This is Vox Pop policy, not protocol state — see the binding's header for why
 * it does not live in Antiphony.
 */
export type PromptStatus = 'live' | 'archived';

export interface PromptAppState {
    replyCount: number;
    /**
     * A plain `Date` at the read boundary — matching `TimestampSchema`'s output
     * type, so callers can hand this straight to a Zod-validated response. The
     * Firestore binding converts from `Timestamp`; the Postgres binding gets a
     * `Date` from the driver for a `timestamptz`. Neither leaks its store's
     * native type past this point.
     */
    lastReplyAt?: Date;
    /**
     * Absent row / absent field both mean `live` — the state is created lazily
     * (on first reply, or on first archive), so "no state" is the norm.
     */
    status: PromptStatus;
    /**
     * Reach counters — `specs/prompt-reach-analytics.md` phase 1.
     *
     * `undefined` is NOT zero, and the distinction is the whole reason these
     * are optional where `replyCount` is not. There is no backfill, so a prompt
     * published before the counters existed reads `undefined`: it was seen, and
     * we have no idea how often. Zero would be a claim; absence is the truth.
     *
     * The counter is created by the first event (`incrementPromptReach` inserts
     * with 1), so a stored 0 does not occur.
     */
    viewCount?: number;
    listenCount?: number;
    /**
     * An operator hid this prompt from the console (migration 0010). Present
     * only when true. Unlike `archived`, the owner cannot undo it, and it does
     * not change what the owner sees: every public read treats it as gone.
     */
    moderationHidden?: true;
    /**
     * The owner keeps this prompt off their public profile (migration 0022).
     * Present only when true. Unlike `moderationHidden` it hides nothing from a
     * reader who has the link: the prompt is still live and takes replies.
     */
    unlisted?: true;
    /**
     * The creator's Bluesky two-post thread for this prompt (migration 0030,
     * `specs/future/bluesky-posting.md` § 2.4). Present only once posted.
     */
    blueskyPost?: PromptBlueskyPostState;
}

export interface PromptBlueskyPostState {
    postUri: string;
    postCid: string;
    replyUri: string;
    replyCid: string;
    did: string;
    postedAt: string;
    showReplies: boolean;
}

/** The reach events `incrementPromptReach` knows how to record. */
export type ReachKind = 'view' | 'listen';
