import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { BACKOFF_BASE_MS, BACKOFF_CEILING_MS, backoffDelayMs } from './backoff';
import { classifyFailure, describeError, PayloadError, statusOf } from './failure';

/**
 * The rule that decides whether a failed attempt costs a write one of its five
 * lives, and how long the engine waits before trying again.
 *
 * Worth its own file because the two directions fail differently: misclassify a
 * refusal as transient and the engine loops forever; misclassify an outage as a
 * refusal and a user in a lift loses five edits with no warning.
 */

function withStatus(status: number): Error {
    return Object.assign(new Error(`HTTP ${status}`), { status });
}

describe('classifyFailure', () => {
    it('treats "never reached the server" as transient', () => {
        // What `fetch` throws with no connectivity: a TypeError, no status.
        expect(classifyFailure(new TypeError('Network request failed'))).toBe('transient');
        expect(classifyFailure(undefined)).toBe('transient');
        expect(classifyFailure('offline')).toBe('transient');
    });

    it('treats every 5xx as transient', () => {
        for (const status of [500, 502, 503, 504]) {
            expect(classifyFailure(withStatus(status))).toBe('transient');
        }
    });

    it('treats throttles, timeouts, and auth expiry (401) as transient', () => {
        for (const status of [401, 408, 425, 429]) {
            expect(classifyFailure(withStatus(status))).toBe('transient');
        }
    });

    it('treats a refusal as permanent', () => {
        // The server answered and said no. The identical payload gets the
        // identical answer, so retrying it forever helps nobody.
        for (const status of [400, 403, 404, 409, 422]) {
            expect(classifyFailure(withStatus(status))).toBe('permanent');
        }
    });

    it('treats an unparseable response as permanent', () => {
        const err = z.object({ id: z.string() }).safeParse({}).error;
        expect(classifyFailure(err)).toBe('permanent');
    });

    it('treats an undecodable queued payload as permanent', () => {
        // The trap this class exists for: `JSON.parse` throws a SyntaxError,
        // which has no status and would otherwise read as "never reached the
        // server" — stalling the pass on that row every time and wedging every
        // newer write behind one that can never succeed.
        expect(classifyFailure(new PayloadError('unreadable'))).toBe('permanent');
        expect(classifyFailure(new SyntaxError('Unexpected end of JSON input'))).toBe('transient');
    });

    it('ignores a non-numeric status', () => {
        expect(statusOf({ status: '404' })).toBeNull();
        expect(classifyFailure({ status: '404' })).toBe('transient');
    });
});

describe('describeError', () => {
    it('leads with the status when there is one', () => {
        expect(describeError(withStatus(400))).toBe('400: HTTP 400');
    });

    it('falls back to the message alone', () => {
        expect(describeError(new Error('Network request failed'))).toBe('Network request failed');
    });
});

describe('backoffDelayMs', () => {
    it('starts at the base delay and doubles', () => {
        expect(backoffDelayMs(1)).toBe(BACKOFF_BASE_MS);
        expect(backoffDelayMs(2)).toBe(BACKOFF_BASE_MS * 2);
        expect(backoffDelayMs(3)).toBe(BACKOFF_BASE_MS * 4);
    });

    it('caps at the ceiling', () => {
        expect(backoffDelayMs(20)).toBe(BACKOFF_CEILING_MS);
        // A device left in a dead zone overnight must not overflow the exponent
        // into Infinity and hand `setTimeout` a NaN.
        expect(backoffDelayMs(10_000)).toBe(BACKOFF_CEILING_MS);
    });

    it('never returns zero, however it is called', () => {
        // A zero delay would busy-loop the retry timer against a dead network.
        expect(backoffDelayMs(0)).toBe(BACKOFF_BASE_MS);
        expect(backoffDelayMs(-5)).toBe(BACKOFF_BASE_MS);
    });
});
