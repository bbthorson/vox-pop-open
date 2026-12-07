import { vi, type Mock } from 'vitest';

export interface LoggerMock {
    trace: Mock;
    debug: Mock;
    info: Mock;
    warn: Mock;
    error: Mock;
    fatal: Mock;
    silent: Mock;
    child: Mock<() => LoggerMock>;
    level: string;
}

/**
 * Stand-in for the default export of `./logger`, covering pino's whole level
 * surface rather than the two or three levels a given test happens to exercise.
 *
 * **Why this exists.** Three test files each hand-enumerated the levels they
 * needed. `rate-limit.test.ts` listed `warn`/`error`/`info`, and the day one
 * log line moved from `info` to `debug`, four *unrelated* bucket-keying tests
 * failed with `default.debug is not a function`. That failure names the mock,
 * not the change that broke it — you go looking at rate-limit keying and find
 * nothing wrong with it. Covering every level means changing a log level is
 * never a test change.
 *
 * `child()` returns a fresh mock rather than a shared one: nothing calls it
 * today, so this only needs to keep a future caller from crashing. If something
 * starts asserting on child-logger output, give it a real fixture then.
 */
export function loggerMock(): LoggerMock {
    return {
        trace: vi.fn(),
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        fatal: vi.fn(),
        silent: vi.fn(),
        child: vi.fn(() => loggerMock()),
        level: 'info',
    };
}
