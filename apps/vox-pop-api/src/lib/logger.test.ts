import { describe, it, expect } from 'vitest';
import { formatWorkerLogLine } from './logger.js';

/**
 * Covers the Workers-only branch of the logger.
 *
 * On Node, pino writes these lines itself and `browser.write` is never called —
 * so this whole code path is invisible to every other test in the suite, and to
 * local dev. It only runs on workerd, in production, where the failure mode is
 * silent: a log line that still appears but has quietly lost its level, its
 * service tag, or (worst) the stack trace off an Error.
 *
 * The assertions below are written against the shape pino's NODE build emits,
 * because the point of the branch is that both runtimes produce the same line.
 */
describe('formatWorkerLogLine', () => {
    it('emits the service tag, a level label, and an ISO timestamp', () => {
        const line = JSON.parse(
            formatWorkerLogLine({ level: 30, time: 1786754395870, msg: 'hello' }),
        );

        expect(line).toMatchObject({
            service: 'vox-pop-api',
            level: 'info',
            msg: 'hello',
        });
        // pino gives browser-mode `write` epoch millis; Cloud/Workers logs want
        // something a human and a log query can both read.
        expect(line.time).toBe('2026-08-15T00:39:55.870Z');
    });

    it('maps every pino level number to its label', () => {
        const labels = [10, 20, 30, 40, 50, 60].map(
            (level) => JSON.parse(formatWorkerLogLine({ level, time: 0 })).level,
        );
        expect(labels).toEqual(['trace', 'debug', 'info', 'warn', 'error', 'fatal']);
    });

    it('passes an unrecognized level through rather than dropping it', () => {
        const line = JSON.parse(formatWorkerLogLine({ level: 35, time: 0 }));
        expect(line.level).toBe(35);
    });

    it('preserves arbitrary structured fields', () => {
        const line = JSON.parse(
            formatWorkerLogLine({
                level: 40,
                time: 0,
                msg: 'signature validation failed',
                requestId: 'req-1',
                method: 'POST',
                status: 403,
            }),
        );
        expect(line).toMatchObject({
            requestId: 'req-1',
            method: 'POST',
            status: 403,
        });
    });

    // The reason this branch exists at all: `JSON.stringify(new Error('boom'))`
    // is `{}`, because an Error has no enumerable own properties. Left alone,
    // every `logger.error({ err }, …)` in this service would log an empty object
    // on Workers while looking perfectly healthy.
    it('serializes an Error instead of stringifying it to {}', () => {
        const err = new Error('boom');
        const line = JSON.parse(formatWorkerLogLine({ level: 50, time: 0, err }));

        expect(line.err).toMatchObject({ type: 'Error', message: 'boom' });
        expect(line.err.stack).toContain('boom');
    });

    it('keeps the concrete Error subclass name', () => {
        const line = JSON.parse(
            formatWorkerLogLine({ level: 50, time: 0, err: new TypeError('bad type') }),
        );
        expect(line.err).toMatchObject({ type: 'TypeError', message: 'bad type' });
    });

    it('follows the cause chain', () => {
        const err = new Error('outer', { cause: new Error('inner') });
        const line = JSON.parse(formatWorkerLogLine({ level: 50, time: 0, err }));

        expect(line.err.cause).toMatchObject({ type: 'Error', message: 'inner' });
    });

    it('serializes an Error under any key, not just `err`', () => {
        // api-client and twilio-recording both log errors under their own keys.
        const line = JSON.parse(
            formatWorkerLogLine({ level: 50, time: 0, cause: new Error('nested') }),
        );
        expect(line.cause).toMatchObject({ type: 'Error', message: 'nested' });
    });

    it('leaves non-Error values untouched', () => {
        const line = JSON.parse(
            formatWorkerLogLine({
                level: 30,
                time: 0,
                obj: { a: 1 },
                arr: [1, 2],
                nul: null,
                str: 'x',
            }),
        );
        expect(line).toMatchObject({ obj: { a: 1 }, arr: [1, 2], nul: null, str: 'x' });
    });

    it('omits msg entirely when pino had none', () => {
        const line = JSON.parse(formatWorkerLogLine({ level: 30, time: 0, only: 'fields' }));
        expect('msg' in line).toBe(false);
        expect(line.only).toBe('fields');
    });
});
