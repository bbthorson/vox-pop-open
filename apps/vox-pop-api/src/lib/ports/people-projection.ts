/**
 * The shape the People projection reads back as, independent of where it is
 * stored.
 *
 * Lifted out of `adapters/outbound/firebase/people-projection.ts` when the
 * Postgres binding landed (`specs/future/cloudflare-migration.md` § 6, Wave 2),
 * for the same reason as `prompt-app-state.ts`: two implementations of a shape
 * that is declared in only one of them can drift into agreeing structurally
 * while meaning different things.
 *
 * Type-only, again like `prompt-app-state.ts` — the operations are two plain
 * exported functions per binding rather than an interface, because there is no
 * third implementation coming and an object would only add indirection to
 * `bindings.ts`.
 */

/**
 * One row of an owner's audience: a person who has replied to them, with the
 * all-time rollup maintained at write time by `recordPersonReply`.
 *
 * ## The timestamps are ISO strings, not `Date`s
 *
 * Unlike `PromptAppState.lastReplyAt`, which is a `Date`. The difference is not
 * an oversight and should not be "fixed" without changing the caller: these
 * values are handed to `EnrichedReplierSchema` and rendered, and the projection
 * has always stored and returned them as ISO strings. A port is the wrong place
 * to change a wire format — the Postgres binding therefore converts the
 * driver's `Date` back to ISO at its own boundary rather than widening this
 * type and pushing the difference outward.
 */
export interface PersonRollup {
    /** The replier's uid — what `getPeopleList` keyed on, so the
     *  `EnrichedReplier` contract is unchanged. */
    personUid: string;
    totalReplies: number;
    /** ISO 8601. Never clobbered after the first reply. */
    firstReplyAt: string;
    /** ISO 8601. The sort key for the audience list. */
    lastReplyAt: string;
}
