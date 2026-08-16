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
}
