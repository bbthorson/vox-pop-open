import { pino } from 'pino';
import { randomUUID } from 'node:crypto';

/**
 * pino logger for the Vox Pop BFF. Single-line JSON to stdout. Same shape
 * across the stack — apps/telephony's logger matches it; only the bound
 * `service` name differs.
 *
 * Log level from `LOG_LEVEL` env (default: `info` in prod, `debug` otherwise).
 * Set `LOG_LEVEL=silent` in tests.
 *
 * ## The `browser` block is what makes this work on Workers
 *
 * This service runs in two runtimes (see `worker.ts`), and pino behaves
 * differently in each. On Node it writes JSON to stdout via `sonic-boom`. On
 * workerd there is no stdout, so every bundler — wrangler's included — resolves
 * pino's `browser` export condition instead, and that build's default is
 * `console.log(obj, msg)`: two arguments, not a JSON line.
 *
 * Left alone that silently degrades production logging in three separate ways,
 * none of which throws:
 *   - `base` is dropped, so lines lose `service`.
 *   - `level` and `time` are absent from the printed output.
 *   - **`err` serializes to `{}`.** `JSON.stringify(new Error(...))` is `{}`,
 *     and `logger.error({ err }, …)` is the dominant call shape in this
 *     service. Every stack trace would vanish while the log line still
 *     appeared, which is the worst version of this bug.
 *
 * So we supply our own `write` that reassembles the Node build's line shape.
 * Node ignores the `browser` block entirely, so this one config serves both
 * runtimes and there is no second logger to keep in sync. Level filtering is
 * applied by pino before `write` is called, so `LOG_LEVEL` still works.
 *
 * Ported verbatim from `apps/telephony/src/lib/logger.ts`, which verified it
 * against workerd via `wrangler dev` — base fields, level labels, ISO
 * timestamps, error stacks, and `logger.child()` bindings all survive.
 */

const isProduction = process.env.NODE_ENV === 'production';

const SERVICE = 'vox-pop-api';

/** pino's numeric levels → the string labels the Node build prints. */
const LEVEL_LABELS: Record<number, string> = {
    10: 'trace',
    20: 'debug',
    30: 'info',
    40: 'warn',
    50: 'error',
    60: 'fatal',
};

/**
 * Replace `Error` values with a plain object, recursively through `cause`.
 *
 * Only needed on the workerd path: an `Error` has no enumerable own properties,
 * so `JSON.stringify` renders it `{}` and the message and stack are lost.
 */
function serializeErrors(value: unknown): unknown {
    if (value instanceof Error) {
        return {
            type: value.name,
            message: value.message,
            stack: value.stack,
            ...(value.cause !== undefined ? { cause: serializeErrors(value.cause) } : {}),
        };
    }
    return value;
}

/**
 * Turn one pino browser-mode log object into the JSON line we print on Workers.
 *
 * Split out from `browser.write` below purely so it can be tested: this code
 * path never executes under Node (and therefore never under vitest), so without
 * a direct unit test it would ship completely unexercised — for logging code
 * whose failure mode is "the log line looks fine but the stack trace is gone",
 * that is not good enough.
 *
 * Exported for tests only; nothing else should call it.
 */
export function formatWorkerLogLine(o: object): string {
    const { level, time, msg, ...rest } = o as {
        level: number;
        time: number;
        msg?: string;
        [k: string]: unknown;
    };
    for (const key of Object.keys(rest)) {
        rest[key] = serializeErrors(rest[key]);
    }
    return JSON.stringify({
        service: SERVICE,
        level: LEVEL_LABELS[level] ?? level,
        time: new Date(time).toISOString(),
        ...(msg !== undefined ? { msg } : {}),
        ...rest,
    });
}

export const logger = pino({
    level: process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug'),
    base: {
        service: SERVICE,
    },
    // Workers-only — see the doc comment above. Inert under Node.
    browser: {
        asObject: true,
        write: (o: object) => {
            console.log(formatWorkerLogLine(o));
        },
    },
});

/** Generate a request correlation ID (used by the request-id middleware). */
export function correlationId(): string {
    return randomUUID();
}
