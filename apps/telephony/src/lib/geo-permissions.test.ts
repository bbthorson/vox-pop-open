import { describe, it, expect, vi } from 'vitest';
import { isAllowedDestination, allowedCallingCodes, destinationForLog } from './geo-permissions.js';

/**
 * Destination allowlisting (launch audit blocker 6).
 *
 * Two paths send traffic to a number somebody else chose: the verification call
 * goes to the number in the setup form, and the invite SMS goes to whoever just
 * called in. Unrestricted by destination, both are the standard shape of
 * international revenue-share fraud — point our outbound leg at a premium-rate
 * range you control and take a cut of what we are billed. The feature working
 * as designed is the exploit, which is why the defence is an allowlist rather
 * than input validation.
 */

describe('destinationForLog', () => {
    it('keeps the region and the last four, and never the whole number', () => {
        const logged = destinationForLog('+882123456789');
        expect(logged).toEqual({ callingPrefix: '+882', phoneNumber: '···6789' });
        expect(JSON.stringify(logged)).not.toContain('882123456789');
    });

    it('gives nothing away for a value that is not a number', () => {
        expect(destinationForLog('not-a-number')).toEqual({ callingPrefix: '', phoneNumber: '' });
        expect(destinationForLog(undefined)).toEqual({ callingPrefix: '', phoneNumber: '' });
    });
});

describe('allowedCallingCodes', () => {
    it('defaults to NANP rather than to everywhere', async () => {
        // An unset env var on a service that spends money per destination must
        // not mean "any destination on earth": the cost of being wrong in that
        // direction is unbounded, and in this one it is a support ticket.
        vi.stubEnv('TELEPHONY_ALLOWED_CALLING_CODES', undefined);
        expect(allowedCallingCodes()).toEqual(['1']);
    });

    it('parses a list, tolerating whitespace and a leading +', async () => {
        vi.stubEnv('TELEPHONY_ALLOWED_CALLING_CODES', ' +1, 44 ,');
        expect(allowedCallingCodes()).toEqual(['1', '44']);
    });

    it('falls back to the default rather than to empty when every entry is junk', async () => {
        // An empty allowlist would refuse every destination, which is a total
        // outage of verification and invites. A misconfigured value should
        // degrade to the safe-and-working state, not the safe-and-broken one.
        vi.stubEnv('TELEPHONY_ALLOWED_CALLING_CODES', 'US,,uk');
        expect(allowedCallingCodes()).toEqual(['1']);
    });
});

describe('isAllowedDestination', () => {
    it('allows a NANP number under the default', () => {
        vi.stubEnv('TELEPHONY_ALLOWED_CALLING_CODES', undefined);
        expect(isAllowedDestination('+15551234567')).toBe(true);
    });

    it('refuses a high-tariff destination that is not on the list', () => {
        vi.stubEnv('TELEPHONY_ALLOWED_CALLING_CODES', undefined);
        // +252 (Somalia) and +881 (satellite) are perennial IRSF destinations.
        expect(isAllowedDestination('+252611234567')).toBe(false);
        expect(isAllowedDestination('+881612345678')).toBe(false);
    });

    it('allows a destination once its code is on the list', () => {
        vi.stubEnv('TELEPHONY_ALLOWED_CALLING_CODES', '1,44');
        expect(isAllowedDestination('+447700900123')).toBe(true);
    });

    it('refuses anything that is not E.164', () => {
        // Reaching here with another shape means an unchecked path exists, and
        // the safe answer to "I cannot tell where this goes" is no.
        for (const bad of ['5551234567', '+1 555 123 4567', 'not-a-phone', '+', '', undefined]) {
            expect(isAllowedDestination(bad)).toBe(false);
        }
    });

    it('does not match a code that merely appears later in the number', () => {
        // Prefix matching, not substring: `+2521…` must not pass because it
        // contains a `1`.
        vi.stubEnv('TELEPHONY_ALLOWED_CALLING_CODES', undefined);
        expect(isAllowedDestination('+252112345678')).toBe(false);
    });
});
