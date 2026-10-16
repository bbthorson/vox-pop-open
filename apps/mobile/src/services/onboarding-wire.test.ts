import { describe, it, expect } from 'vitest';
import type { ProfileViewSelf } from '@vox-pop/shared/types/views';
import {
    NEW_ACCOUNT_WINDOW_MS,
    ONBOARDING_STEPS,
    buildDetailsPatch,
    canSkipOnboarding,
    isNewAccount,
    isProfileUsable,
    nextStep,
    onboardingGateFor,
    previousStep,
    stepProgress,
    toOnboardingDraft,
    validateDetails,
    validateHandle,
    type OnboardingStep,
} from './onboarding-wire';

/**
 * The gate rule is the part of this feature whose failure modes are silent:
 * one direction strands a new user on an unexplained empty inbox, the other
 * puts a set-up user in a redirect loop. Both are states you only discover by
 * signing in as the wrong kind of account, so they get covered here.
 */

/** A fixed clock, so "new account" is a property of the fixture and not of the wall. */
const NOW = new Date('2026-08-09T12:00:00.000Z').getTime();

function agoMs(ms: number): Date {
    return new Date(NOW - ms);
}

/**
 * A profile shaped like what `GET /users/me` returns after AT-Proto sign-in.
 *
 * `createdAt` defaults to a minute ago — the normal case, since mobile's
 * sign-in creates the account moments before the gate first runs.
 */
function profileFixture(overrides: Partial<ProfileViewSelf> = {}): ProfileViewSelf {
    return {
        id: 'uid-1',
        handle: 'brad',
        displayName: 'brad',
        bio: null,
        avatarUrl: null,
        website: null,
        links: [],
        createdAt: agoMs(60_000),
        unreadReplyCount: 0,
        newReplierCount: 0,
        ...overrides,
    } as ProfileViewSelf;
}

/** An account that has been on the product a while — the web-dashboard user. */
function establishedProfile(overrides: Partial<ProfileViewSelf> = {}): ProfileViewSelf {
    return profileFixture({ createdAt: agoMs(400 * 24 * 60 * 60 * 1000), ...overrides });
}

describe('isProfileUsable', () => {
    it('rejects the not-onboarded states the BFF answers 200 for', () => {
        expect(isProfileUsable(null)).toBe(false);
        expect(isProfileUsable(undefined)).toBe(false);
        expect(isProfileUsable(profileFixture({ handle: null }))).toBe(false);
        expect(isProfileUsable(profileFixture({ handle: '' }))).toBe(false);
    });

    it('accepts a profile with a handle', () => {
        expect(isProfileUsable(profileFixture())).toBe(true);
    });
});

describe('isNewAccount', () => {
    it('counts an account created moments ago', () => {
        expect(isNewAccount(profileFixture(), NOW)).toBe(true);
    });

    it('stops counting one past the window', () => {
        expect(isNewAccount(profileFixture({ createdAt: agoMs(NEW_ACCOUNT_WINDOW_MS - 1) }), NOW))
            .toBe(true);
        expect(isNewAccount(profileFixture({ createdAt: agoMs(NEW_ACCOUNT_WINDOW_MS) }), NOW))
            .toBe(false);
    });

    it('reads server clock skew as new rather than as ancient', () => {
        expect(isNewAccount(profileFixture({ createdAt: new Date(NOW + 5_000) }), NOW)).toBe(true);
    });

    it('falls to "not new" when the timestamp is missing or unusable', () => {
        // The quiet direction: it only gates the skippable half of the gate,
        // and guessing "new" would show the flow to an established user.
        expect(isNewAccount(profileFixture({ createdAt: undefined }), NOW)).toBe(false);
        expect(isNewAccount(profileFixture({ createdAt: new Date('nonsense') }), NOW)).toBe(false);
        expect(isNewAccount(null, NOW)).toBe(false);
    });
});

describe('onboardingGateFor', () => {
    it('requires onboarding when there is no profile document at all', () => {
        expect(onboardingGateFor(null, true, NOW)).toBe('onboarding');
    });

    it('requires onboarding when the profile has no handle, however old it is', () => {
        // Age is deliberately not consulted on this branch: an account with no
        // handle needs setup whether it was made today or last year.
        expect(onboardingGateFor(establishedProfile({ handle: null }), true, NOW)).toBe(
            'onboarding',
        );
    });

    it('onboards a brand-new account despite it already having a handle', () => {
        // The case apps/web's handle-only rule misses entirely: AT-Proto
        // sign-in derives and claims a handle at account creation, so a
        // brand-new account is already "usable" by that test.
        expect(onboardingGateFor(profileFixture(), false, NOW)).toBe('onboarding');
    });

    it('leaves an established account alone on a device that has never seen the flow', () => {
        // The web-dashboard user installing mobile for the first time. The
        // device flag is empty for them exactly as it is for a new signup, so
        // account age is the only thing telling the two apart.
        expect(onboardingGateFor(establishedProfile(), false, NOW)).toBe('ready');
    });

    it('lets a new account that has already seen the flow straight through', () => {
        expect(onboardingGateFor(profileFixture(), true, NOW)).toBe('ready');
    });

    it('cannot loop: every reason to onboard is one the flow clears', () => {
        // The flow claims a handle (making the profile usable) and marks the
        // device flag on every exit. Applying both must flip the answer —
        // if it does not, finishing onboarding returns you to onboarding.
        const before = profileFixture({ handle: null });
        expect(onboardingGateFor(before, false, NOW)).toBe('onboarding');

        const after = profileFixture({ handle: 'claimed' });
        expect(onboardingGateFor(after, true, NOW)).toBe('ready');
    });

    it('decays towards ready as the account ages, never away from it', () => {
        // Age can only ever remove a reason to onboard, which is what keeps it
        // from being a way back into the flow.
        const profile = profileFixture();
        expect(onboardingGateFor(profile, false, NOW)).toBe('onboarding');
        expect(onboardingGateFor(profile, false, NOW + NEW_ACCOUNT_WINDOW_MS)).toBe('ready');
    });
});

describe('canSkipOnboarding', () => {
    it('offers the exit only when the account already works', () => {
        expect(canSkipOnboarding(profileFixture())).toBe(true);
    });

    it('closes the exit when there is no handle to receive anything at', () => {
        expect(canSkipOnboarding(profileFixture({ handle: null }))).toBe(false);
        expect(canSkipOnboarding(null)).toBe(false);
    });
});

describe('steps', () => {
    it('fills the progress rail across the three steps', () => {
        expect(stepProgress('handle')).toBe(33);
        expect(stepProgress('profile')).toBe(67);
        expect(stepProgress('calls')).toBe(100);
    });

    it('walks forwards and backwards, stopping at both ends', () => {
        expect(previousStep('handle')).toBeNull();
        expect(previousStep('profile')).toBe('handle');
        expect(nextStep('profile')).toBe('calls');
        expect(nextStep('calls')).toBeNull();
    });

    it('reaches the last step by walking from the first', () => {
        let step: OnboardingStep = ONBOARDING_STEPS[0];
        const walked: OnboardingStep[] = [step];
        for (let hop = nextStep(step); hop; hop = nextStep(step)) {
            step = hop;
            walked.push(step);
        }
        expect(walked).toEqual([...ONBOARDING_STEPS]);
    });
});

describe('toOnboardingDraft', () => {
    it('prefills from the values AT-Proto sign-in derived', () => {
        expect(toOnboardingDraft(profileFixture({ displayName: 'Brad', bio: 'Hi' }))).toEqual({
            handle: 'brad',
            displayName: 'Brad',
            bio: 'Hi',
        });
    });

    it('collapses every absent value to a string, never undefined', () => {
        // A TextInput handed `undefined` goes uncontrolled and stops tracking
        // state, which reads as a field that refuses to clear.
        expect(toOnboardingDraft(null)).toEqual({ handle: '', displayName: '', bio: '' });
        expect(toOnboardingDraft(profileFixture({ handle: null, displayName: null }))).toEqual({
            handle: '',
            displayName: '',
            bio: '',
        });
    });

    it('normalizes a prefilled handle rather than trusting its source', () => {
        expect(toOnboardingDraft(profileFixture({ handle: 'Brad.T' })).handle).toBe('bradt');
    });
});

describe('validateHandle', () => {
    it('accepts a legal handle', () => {
        expect(validateHandle('brad_1')).toBeNull();
    });

    it('rejects with the shared schema’s own messages', () => {
        expect(validateHandle('ab')).toMatch(/at least 3/i);
        expect(validateHandle('a'.repeat(21))).toMatch(/under 20/i);
        expect(validateHandle('Brad')).toMatch(/lowercase/i);
    });
});

describe('validateDetails', () => {
    it('passes the empty draft — the schema makes both fields optional', () => {
        expect(validateDetails({ displayName: '', bio: '' })).toEqual({});
    });

    it('enforces the shared limits rather than a second local opinion', () => {
        const errors = validateDetails({ displayName: 'a'.repeat(51), bio: 'b'.repeat(161) });
        expect(errors.displayName).toMatch(/under 50/i);
        expect(errors.bio).toMatch(/under 160/i);
    });
});

describe('buildDetailsPatch', () => {
    it('sends only the two fields this step edits', () => {
        // Narrow on purpose: PATCH /users/me is partial, so an avatar or link
        // list set on the web dashboard survives a mobile onboarding pass.
        expect(buildDetailsPatch({ handle: 'brad', displayName: ' Brad ', bio: ' Hi ' })).toEqual({
            displayName: 'Brad',
            bio: 'Hi',
        });
    });
});
