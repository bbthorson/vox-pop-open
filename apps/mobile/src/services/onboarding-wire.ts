import { ProfileFormSchema, normalizeHandle } from '@vox-pop/shared/types/settings';
import type { ProfileViewSelf } from '@vox-pop/shared/types/views';
import { fieldErrorsFromZod, type FieldErrors } from '@/lib/form-errors';

/**
 * First-run onboarding — the pure half.
 *
 * Everything here is a decision or a projection: which screen the entry gate
 * should send you to, which step comes next, what the form starts out holding,
 * and whether what it holds is valid. No `react-native`, no `expo-*`, no
 * `apiClient`, which is what lets vitest reach it (vitest.config.ts § Scope) —
 * and the gate rule in particular is the one piece of this feature where being
 * wrong is invisible until a user is either staring at an unexplained empty
 * inbox or stuck in a redirect loop.
 *
 * **The rules are imported, never re-derived.** `ProfileFormSchema`,
 * `normalizeHandle` and (via the schema) `PROFILE_LIMITS` come from
 * `@vox-pop/shared/types/settings`, the same module `ProfileSettingsScreen` and
 * apps/web's profile form use. A handle this flow accepts is one the settings
 * screen accepts and one `POST /users/me/handle` accepts.
 */

// ---------------------------------------------------------------------------
// The entry gate
// ---------------------------------------------------------------------------

/**
 * Where `app/index.tsx` should send a signed-in user.
 *
 * `pending` is not in this union on purpose — "we don't know yet" is the
 * caller's state (auth still initializing, profile still in flight), not a
 * property of a profile. Keeping it out means this function is total over the
 * data it actually receives.
 */
export type OnboardingGate = 'onboarding' | 'ready';

/**
 * Does this profile let the app do its job?
 *
 * A null profile is "signed in, never provisioned" — the BFF answers that as a
 * **200 with a null body** rather than a 404, because it is a normal state
 * (`users-me.ts`). A profile without a handle is the same story one step later:
 * there is no public page for a caller to reply on.
 *
 * Both are unrecoverable-by-waiting, so both mean onboarding is *required* and
 * cannot be skipped.
 */
export function isProfileUsable(profile: ProfileViewSelf | null | undefined): boolean {
    return profile != null && typeof profile.handle === 'string' && profile.handle.length > 0;
}

/**
 * How recently an account must have been created to still count as new.
 *
 * The window exists because there is no "was this account just created?" bit to
 * read. Mobile's AT-Proto sign-in creates the account seconds before the gate
 * first runs, so in the normal path the age is measured in seconds and any
 * sane window works — the size only decides how long a first run survives being
 * interrupted. A day covers "signed up on the train, opened it properly that
 * evening" without ever reaching a user who has been on the product for a week.
 */
export const NEW_ACCOUNT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Was this account created recently enough to be on its first run?
 *
 * `createdAt` arrives as an ISO string and is coerced to a `Date` by
 * `ProfileViewSelfSchema` (see `FirestoreTimestampSchema`), so it is already a
 * `Date` by the time it reaches here.
 *
 * **An unreadable or missing `createdAt` means "not new."** That is the quiet
 * direction, and it is the right one for a signal that only gates the
 * *skippable* half of the gate: guessing "new" would show the flow to an
 * established user, while guessing "not new" costs a genuinely new account
 * nothing it cannot recover — the `!isProfileUsable` branch above still catches
 * an account that actually has no handle, unskippably, and it does not consult
 * this at all.
 */
export function isNewAccount(
    profile: ProfileViewSelf | null | undefined,
    now: number = Date.now(),
): boolean {
    const createdAt = profile?.createdAt;
    if (!(createdAt instanceof Date) || Number.isNaN(createdAt.getTime())) return false;
    // A negative age is clock skew — a server slightly ahead of the handset —
    // and describes an account created moments ago, so it reads as new. A
    // device whose clock is set years into the past will read every account as
    // new; that costs one skippable pass on a device that is already lying
    // about the date.
    return now - createdAt.getTime() < NEW_ACCOUNT_WINDOW_MS;
}

/**
 * The gate rule.
 *
 * **Why not apps/web's one signal.** Web decides with `getRedirectPath`, which
 * is `user.handle ? '/' : '/onboard'`. That rule is very nearly dead here: AT
 * Protocol OAuth is mobile's only sign-in, and the BFF's
 * `system/atproto/signin` *derives* a handle (and a display name, from the
 * Bluesky handle's first label) for every account it creates, inside the same
 * transaction that links the identity. So by the time the app can ask
 * `GET /users/me`, a brand-new account already has a handle — and a
 * handle-only gate would send every first-run user straight to an empty inbox,
 * which is exactly the hole this feature exists to close.
 *
 * So there are two ways in:
 *   - `!isProfileUsable` → onboarding is **required**. Server truth, survives a
 *     reinstall, and covers the account that genuinely has nothing. Age is not
 *     consulted: an account with no handle needs setup however old it is.
 *   - a **new account** this device has not already introduced itself to →
 *     onboarding is **offered**, and skippable (see {@link canSkipOnboarding}).
 *
 * **Both halves of that second condition are load-bearing, in opposite
 * directions.** The device flag alone would show the flow to everyone who
 * installs the app — including someone who set up on the web dashboard two
 * years ago, for whom it is pure noise. The account age alone would re-show it
 * on every launch for the first day. Together they mean: new accounts get it
 * once, and nobody else gets it at all.
 *
 * The loop-safety property survives that: this still only returns `onboarding`
 * for reasons the flow itself clears — it claims a handle, and it marks the
 * device flag on every exit including the skip — so completing it always
 * changes the answer. Account age only ever decays *towards* `ready`.
 */
export function onboardingGateFor(
    profile: ProfileViewSelf | null | undefined,
    hasSeenIntro: boolean,
    now: number = Date.now(),
): OnboardingGate {
    if (!isProfileUsable(profile)) return 'onboarding';
    if (!hasSeenIntro && isNewAccount(profile, now)) return 'onboarding';
    return 'ready';
}

/**
 * May the user leave the flow without finishing it?
 *
 * Only when the account is already usable — i.e. they are here because this
 * device hasn't shown the intro, not because there is nothing to show. A user
 * with no handle who bails out lands on an inbox that can never receive
 * anything, so that exit is closed.
 */
export function canSkipOnboarding(profile: ProfileViewSelf | null | undefined): boolean {
    return isProfileUsable(profile);
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

/**
 * The three steps, in order.
 *
 * Web's flow is two (`identity` → `profile`). The third is mobile-only and is
 * the reason this is a flow rather than a form: on web you arrive at a
 * dashboard that shows you what the product is. Here you arrive at an inbox
 * that is empty and will *stay* empty until calls are diverted into it, and an
 * empty list explains nothing about a product whose job is "your missed calls
 * come here and your prompt greets the caller" (spec § 2). See `CallsStep`.
 */
export const ONBOARDING_STEPS = ['handle', 'profile', 'calls'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/** 0–100 for `StepProgressBar` — the rail fills as the last step completes. */
export function stepProgress(step: OnboardingStep): number {
    const index = ONBOARDING_STEPS.indexOf(step);
    return Math.round(((index + 1) / ONBOARDING_STEPS.length) * 100);
}

/** The step before `step`, or null when it is the first. */
export function previousStep(step: OnboardingStep): OnboardingStep | null {
    const index = ONBOARDING_STEPS.indexOf(step);
    return index > 0 ? ONBOARDING_STEPS[index - 1]! : null;
}

/** The step after `step`, or null when it is the last. */
export function nextStep(step: OnboardingStep): OnboardingStep | null {
    const index = ONBOARDING_STEPS.indexOf(step);
    return index >= 0 && index < ONBOARDING_STEPS.length - 1 ? ONBOARDING_STEPS[index + 1]! : null;
}

// ---------------------------------------------------------------------------
// Form state
// ---------------------------------------------------------------------------

/** What the flow's two form steps hold. A strict subset of `ProfileFormValues`. */
export interface OnboardingDraft {
    handle: string;
    displayName: string;
    bio: string;
}

/**
 * Server shape → draft.
 *
 * Every absent value collapses to `''` for the same reason
 * `toProfileFormValues` does it: a React Native `TextInput` handed `undefined`
 * goes uncontrolled and stops tracking state.
 *
 * The prefill is doing real work here rather than being a courtesy. The derived
 * handle and display name that `system/atproto/signin` minted are already on
 * this profile, so step 1 opens on the handle the user *has* and step 2 on the
 * name they were given — the flow reads as "confirm this" rather than "invent
 * something", which is a much cheaper ask and produces better handles than an
 * empty box does.
 */
export function toOnboardingDraft(profile: ProfileViewSelf | null | undefined): OnboardingDraft {
    return {
        // Normalized on the way in: a handle derived server-side went through
        // the BFF's own validator, but this field's contract is that its visible
        // value is always a legal one, and a prefill is not exempt from that.
        handle: normalizeHandle(profile?.handle || ''),
        displayName: profile?.displayName || '',
        bio: profile?.bio || '',
    };
}

/** Just the handle rule, lifted off the shared form schema. */
const HandleSchema = ProfileFormSchema.shape.handle;

/** Just the two step-2 fields, lifted off the shared form schema. */
const DetailsSchema = ProfileFormSchema.pick({ displayName: true, bio: true });

/**
 * Validate the handle. Returns the message to render, or null when it is fine.
 *
 * A single string rather than a `FieldErrors` map because the step has exactly
 * one field, and `errorFor(errors, 'handle')` at the call site would be
 * ceremony around an object that can only ever hold one key.
 */
export function validateHandle(candidate: string): string | null {
    const parsed = HandleSchema.safeParse(candidate);
    return parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Invalid handle');
}

/**
 * Validate the display name and bio.
 *
 * Note what this does NOT enforce: a *required* display name. The shared schema
 * makes it optional (an existing user is allowed to clear it from settings), so
 * requiring it here would mean this flow rejecting a value the settings form
 * and the server both accept — a second opinion about a rule that already has
 * one. Step 2 instead keeps its primary button disabled while the field is
 * blank, which is how apps/web's flow expresses the same "don't leave here
 * nameless" nudge without forking the schema.
 */
export function validateDetails(draft: Pick<OnboardingDraft, 'displayName' | 'bio'>): FieldErrors {
    const parsed = DetailsSchema.safeParse({ displayName: draft.displayName, bio: draft.bio });
    return parsed.success ? {} : fieldErrorsFromZod(parsed.error);
}

/** The `PATCH /users/me` body step 2 sends. */
export interface OnboardingDetailsPatch {
    displayName: string;
    bio: string;
}

/**
 * Draft → patch.
 *
 * Deliberately narrow: two fields, not the whole profile. `PATCH /users/me` is
 * a partial update, so sending only what this step edits means an avatar, a
 * website or a link list set on the web dashboard survives a mobile onboarding
 * pass untouched. `handle` is absent because step 1 already claimed it through
 * `POST /users/me/handle`, which is transactional against the `handles` index;
 * re-sending it here would run a second claim for no reason.
 */
export function buildDetailsPatch(draft: OnboardingDraft): OnboardingDetailsPatch {
    return { displayName: draft.displayName.trim(), bio: draft.bio.trim() };
}
