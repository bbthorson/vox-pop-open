import { describe, expect, it } from 'vitest';
import {
    ForwardingConfigSchema,
    ForwardingSetupSchema,
    MAX_VERIFICATION_ATTEMPTS,
    PhoneLookupSchema,
    STEP_PROGRESS,
    VERIFICATION_TIMEOUT_MS,
    canRetryVerification,
    forwardingStepFor,
    isVerificationTimedOut,
    type ForwardingConfig,
} from './call-forwarding-wire';

function configFixture(overrides: Partial<ForwardingConfig> = {}): ForwardingConfig {
    return {
        phoneNumber: '+15558675309',
        lineType: 'mobile',
        carrier: 'Verizon',
        numberKind: 'shared',
        voxpopNumber: '+12628103616',
        verificationStatus: 'pending',
        verificationAttempts: 0,
        failureReason: null,
        enabled: false,
        ...overrides,
    };
}

describe('ForwardingConfigSchema', () => {
    it('reads a response from a telephony deploy that predates the rename', () => {
        const { numberKind: _omit, ...rest } = configFixture();
        expect(ForwardingConfigSchema.parse({ ...rest, tier: 'paid' })).toMatchObject({
            numberKind: 'dedicated',
        });
        expect(ForwardingConfigSchema.parse({ ...rest, tier: 'free' })).toMatchObject({
            numberKind: 'shared',
        });
    });

    it('parses the telephony config payload', () => {
        expect(ForwardingConfigSchema.parse(configFixture())).toMatchObject({ numberKind: 'shared' });
    });

    it('drops the timestamp fields rather than parsing them', () => {
        // The pick exists so a Firestore-shaped `createdAt` can never fail a
        // screen that renders no timestamps at all.
        const parsed = ForwardingConfigSchema.parse({
            ...configFixture(),
            createdAt: { _seconds: 1, _nanoseconds: 0 },
            updatedAt: 'not even a date',
            lastVerificationAt: null,
        });
        expect(parsed).not.toHaveProperty('createdAt');
        expect(parsed).not.toHaveProperty('lastVerificationAt');
    });

    it('applies the record schema’s defaults for an unverified config', () => {
        const { verificationStatus, verificationAttempts, enabled, ...bare } = configFixture();
        void verificationStatus;
        void verificationAttempts;
        void enabled;
        const parsed = ForwardingConfigSchema.parse(bare);
        expect(parsed.verificationStatus).toBe('pending');
        expect(parsed.verificationAttempts).toBe(0);
        expect(parsed.enabled).toBe(false);
    });

    it('rejects an unknown verification status', () => {
        expect(
            ForwardingConfigSchema.safeParse(configFixture({
                verificationStatus: 'bogus' as ForwardingConfig['verificationStatus'],
            })).success,
        ).toBe(false);
    });
});

describe('ForwardingSetupSchema', () => {
    it('parses the setup response, defaulting an empty instruction set', () => {
        const parsed = ForwardingSetupSchema.parse({
            config: configFixture(),
            instructions: { carrier: { id: 'verizon', name: 'Verizon' } },
        });
        expect(parsed.instructions.steps).toEqual([]);
        expect(parsed.instructions.isKnownCarrier).toBe(false);
    });

    it('accepts an unknown carrier', () => {
        const parsed = ForwardingSetupSchema.parse({
            config: configFixture(),
            instructions: { carrier: null, steps: ['Call your carrier'], isKnownCarrier: false },
        });
        expect(parsed.instructions.carrier).toBeNull();
    });
});

describe('PhoneLookupSchema', () => {
    it('defaults both fields when Twilio knows nothing', () => {
        expect(PhoneLookupSchema.parse({})).toEqual({ lineType: null, carrier: null });
    });
});

describe('forwardingStepFor', () => {
    it('is idle with no config', () => {
        expect(forwardingStepFor(null)).toBe('idle');
    });

    it('sends a fresh config to the instructions step', () => {
        expect(forwardingStepFor(configFixture())).toBe('instructions');
    });

    it('follows the in-flight and failed states', () => {
        expect(forwardingStepFor(configFixture({ verificationStatus: 'verifying' }))).toBe(
            'verifying',
        );
        expect(forwardingStepFor(configFixture({ verificationStatus: 'failed' }))).toBe('failed');
    });

    it('only reports verified when forwarding is actually enabled', () => {
        // A verified-but-disabled config is not routing calls, and saying
        // "forwarding active" about it would misdescribe where calls go.
        expect(
            forwardingStepFor(configFixture({ verificationStatus: 'verified', enabled: true })),
        ).toBe('verified');
        expect(
            forwardingStepFor(configFixture({ verificationStatus: 'verified', enabled: false })),
        ).toBe('instructions');
    });
});

describe('isVerificationTimedOut', () => {
    const start = 1_000_000;

    it('is false while inside the budget, true past it', () => {
        expect(isVerificationTimedOut(start, start)).toBe(false);
        expect(isVerificationTimedOut(start, start + VERIFICATION_TIMEOUT_MS)).toBe(false);
        expect(isVerificationTimedOut(start, start + VERIFICATION_TIMEOUT_MS + 1)).toBe(true);
    });

    it('is false when no verification is running', () => {
        expect(isVerificationTimedOut(null, start + 10 * VERIFICATION_TIMEOUT_MS)).toBe(false);
    });
});

describe('canRetryVerification', () => {
    it('stops offering a retry the server would answer with a 429', () => {
        expect(canRetryVerification(configFixture({ verificationAttempts: 0 }))).toBe(true);
        expect(
            canRetryVerification(
                configFixture({ verificationAttempts: MAX_VERIFICATION_ATTEMPTS - 1 }),
            ),
        ).toBe(true);
        expect(
            canRetryVerification(configFixture({ verificationAttempts: MAX_VERIFICATION_ATTEMPTS })),
        ).toBe(false);
    });

    it('is false with no config', () => {
        expect(canRetryVerification(null)).toBe(false);
    });
});

describe('STEP_PROGRESS', () => {
    it('covers every step and never leaves the rail', () => {
        for (const value of Object.values(STEP_PROGRESS)) {
            expect(value).toBeGreaterThanOrEqual(0);
            expect(value).toBeLessThanOrEqual(100);
        }
        expect(STEP_PROGRESS.verified).toBe(100);
    });
});
