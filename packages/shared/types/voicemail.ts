/**
 * Voicemail routing — the rules apps/web and apps/mobile must agree on.
 *
 * The BFF owns the routing itself (`GET/PUT /api/v1/users/me/voicemail*`), but
 * two rules have to be re-stated client-side and therefore have to be stated
 * ONCE:
 *
 * 1. **What an un-targeted caller actually reaches.** The server resolves the
 *    pinned `defaultPromptId`, falling back to the owner's newest live prompt
 *    when it is unset *or no longer resolvable*. A screen that describes the
 *    greeting has to mirror that fallback exactly, or it confidently names a
 *    prompt telephony would never play. The alternative — asking the server —
 *    is a system-auth route neither client can call.
 *
 * 2. **Which prompts may be pinned.** The write route only checks authorship,
 *    so "may be pinned" is a product rule with no server-side expression, and
 *    two clients inventing it separately is two answers.
 *
 * These lived in `apps/mobile/src/services/voicemail-wire.ts` while the picker
 * was mobile-only. Flipping `voicemail-pick-prompt` off `comingSoon` made them
 * web's problem too, which is the moment to move rather than copy.
 *
 * Generic over the prompt shape because the two clients project different wire
 * types onto it — mobile's `PromptItem`, web's `PromptView.record` — and
 * neither should have to reshape into a third just to ask these questions.
 */

/**
 * The minimum a prompt must expose to take part in voicemail routing.
 *
 * `createdAt` is epoch milliseconds: mobile already carries it that way, and
 * web's `FirestoreTimestamp` is a `Date`, so the projection is `.getTime()`.
 */
export interface VoicemailPromptCandidate {
    id: string;
    title: string;
    status: 'live' | 'archived';
    createdAt: number;
}

/** The routing fields these rules read. Deliberately narrower than the wire shape. */
export interface VoicemailRoutingLike {
    defaultPromptId: string | null;
}

/**
 * What a caller reaches, and why.
 *
 * The `why` is the point. "Callers respond to your latest prompt" is the
 * screen's headline claim and it is **false** in two of these four cases, so
 * collapsing them into a prompt-or-nothing would make the screen assert a
 * default instead of reporting state.
 */
export type VoicemailTarget<P extends VoicemailPromptCandidate = VoicemailPromptCandidate> =
    /** A specific prompt is pinned and still exists. */
    | { kind: 'pinned'; prompt: P }
    /** Nothing pinned — the newest live prompt, which is the normal case. */
    | { kind: 'latest'; prompt: P }
    /** A prompt was pinned and has since gone; callers get the newest live one. */
    | { kind: 'stale-pin'; prompt: P }
    /** No prompt to reach at all. */
    | { kind: 'none' };

/**
 * The single live prompt, if there is one.
 *
 * Newest wins when several are live, so the answer is deterministic rather than
 * "whatever sorted first".
 *
 * That tie-break used to be defensive — a free account was to be capped at one
 * live prompt (`docs/feature-gates.md`), making several the paid edge case. That
 * cap was never built and is probably being replaced by a paid number for
 * voicemail (2026-08-09), so **treat several live prompts as the normal case**.
 * Which is fine here: this is only the FALLBACK for an unset `defaultPromptId`,
 * and a user holding many prompts should be pinning one rather than relying on
 * recency.
 */
export function newestLivePrompt<P extends VoicemailPromptCandidate>(
    prompts: readonly P[],
): P | null {
    const live = prompts.filter((p) => p.status === 'live');
    if (live.length === 0) return null;
    return live.reduce((newest, p) => (p.createdAt > newest.createdAt ? p : newest));
}

/**
 * Resolve what an un-targeted caller reaches, mirroring the BFF's
 * `GET /system/voicemail/routing` rule.
 */
export function resolveVoicemailTarget<P extends VoicemailPromptCandidate>(
    routing: VoicemailRoutingLike | null | undefined,
    prompts: readonly P[],
): VoicemailTarget<P> {
    const pinnedId = routing?.defaultPromptId ?? null;

    if (pinnedId) {
        // Resolved by id regardless of status: archiving a prompt does not
        // delete it, and the server resolves a pin the same way. A pin the
        // picker would no longer OFFER is still a pin the server will honour,
        // and reporting otherwise would be a lie about the caller experience.
        const pinned = prompts.find((p) => p.id === pinnedId);
        if (pinned) return { kind: 'pinned', prompt: pinned };

        const fallback = newestLivePrompt(prompts);
        return fallback ? { kind: 'stale-pin', prompt: fallback } : { kind: 'none' };
    }

    const live = newestLivePrompt(prompts);
    return live ? { kind: 'latest', prompt: live } : { kind: 'none' };
}

/**
 * The prompts a picker may offer as the greeting, newest first.
 *
 * Live prompts only. Archiving is how you retire a prompt from the dashboard,
 * so offering one as the thing every caller hears would be the picker actively
 * proposing the contradiction. The write route does not enforce this — it only
 * checks authorship — which is exactly why the rule has to live somewhere both
 * clients read rather than in one screen's JSX.
 *
 * The exception is the **currently pinned** prompt: if it has since been
 * archived it stays in the list, because a picker whose current value is absent
 * from its own options renders as either blank or wrong, and the user did
 * deliberately choose it. Offering it is how they can see it and change it.
 */
export function voicemailPromptChoices<P extends VoicemailPromptCandidate>(
    prompts: readonly P[],
    defaultPromptId: string | null | undefined,
): P[] {
    return keepableChoices(prompts, (p) => p.id === defaultPromptId);
}

/**
 * Live prompts, newest first, plus any prompt `keep` vouches for.
 *
 * The pattern behind both pickers: a retired prompt is not something you would
 * newly choose, but one you already chose has to stay visible or the control
 * silently loses its own value.
 */
function keepableChoices<P extends VoicemailPromptCandidate>(
    prompts: readonly P[],
    keep: (prompt: P) => boolean,
): P[] {
    return prompts
        .filter((p) => p.status === 'live' || keep(p))
        .sort((a, b) => b.createdAt - a.createdAt);
}

// ---------------------------------------------------------------------------
// Keypad extensions
// ---------------------------------------------------------------------------

/**
 * Extensions are the caller's keypad input, so they're digits — nothing else
 * can be dialed. Bounded at 6 to keep the "enter it now followed by pound"
 * interaction humane, and to stop an owner minting an extension long enough to
 * be un-enterable.
 *
 * Shared with the BFF's `voicemail-routing` binding, which remains the
 * ENFORCING half — this copy exists so a client can tell the user their code
 * is malformed without spending a round trip to be told the same thing.
 */
export const EXTENSION_PATTERN = /^[0-9]{1,6}$/;

/**
 * Hard cap on how many extensions one owner can mint — bounds both the stored
 * doc size and the number of Antiphony hydration reads the IVR menu costs on
 * every inbound call.
 */
export const MAX_EXTENSIONS = 20;

/** `digits → promptId`, exactly as stored and as the IVR reads it. */
export type ExtensionMap = Readonly<Record<string, string>>;

/**
 * What this prompt answers to, if anything.
 *
 * The map is keyed by digits because that is the question the IVR asks on
 * every call; the dashboard asks the inverse, which is this cheap walk.
 */
export function extensionForPrompt(extensions: ExtensionMap, promptId: string): string | null {
    return Object.entries(extensions).find(([, id]) => id === promptId)?.[0] ?? null;
}

/** Why a proposed extension cannot be assigned. `null` means it can. */
export type ExtensionProblem = 'invalid-format' | 'taken' | 'too-many';

/**
 * Predict the server's answer before asking it.
 *
 * Each case here corresponds to a real status the route returns (400 malformed,
 * 409 taken, 400 too many). Checking client-side is not a substitute for that
 * enforcement — a concurrent write from the other client can still lose the
 * race — it just means the common mistakes surface as you type instead of as
 * an error toast.
 */
export function validateExtension(
    extension: string,
    promptId: string,
    extensions: ExtensionMap,
): ExtensionProblem | null {
    if (!EXTENSION_PATTERN.test(extension)) return 'invalid-format';

    const owner = extensions[extension];
    if (owner != null && owner !== promptId) return 'taken';

    // Reassigning a prompt that already has a code is a move, so it cannot push
    // the count over the cap — only a prompt with no code today can.
    const isNewAssignment = extensionForPrompt(extensions, promptId) == null;
    if (isNewAssignment && Object.keys(extensions).length >= MAX_EXTENSIONS) return 'too-many';

    return null;
}

/**
 * The map after assigning `extension` to `promptId` (or clearing it with null).
 *
 * Mirrors the server transaction's move-not-add rule: a prompt answers to at
 * most one extension, so reassigning drops its old key rather than leaving a
 * second one dangling. Clients apply this to their cached copy after a
 * successful write, which is why it has to be the same rule and not an
 * approximation of it.
 */
export function applyExtensionChange(
    extensions: ExtensionMap,
    promptId: string,
    extension: string | null,
): Record<string, string> {
    const next = Object.fromEntries(
        Object.entries(extensions).filter(([, id]) => id !== promptId),
    );
    if (extension) next[extension] = promptId;
    return next;
}

/** One row of the keypad-menu editor: a prompt and the code it answers to. */
export interface VoicemailExtensionRow<P extends VoicemailPromptCandidate> {
    prompt: P;
    extension: string | null;
}

/**
 * The prompts a keypad-menu editor should list, newest first.
 *
 * Live prompts, plus any prompt that currently HOLDS an extension even if it
 * has since been archived — otherwise that code stays in the IVR menu, being
 * read out to callers, with no surface anywhere that can clear it.
 */
export function voicemailExtensionRows<P extends VoicemailPromptCandidate>(
    prompts: readonly P[],
    extensions: ExtensionMap,
): VoicemailExtensionRow<P>[] {
    return keepableChoices(prompts, (p) => extensionForPrompt(extensions, p.id) != null).map(
        (prompt) => ({ prompt, extension: extensionForPrompt(extensions, prompt.id) }),
    );
}
