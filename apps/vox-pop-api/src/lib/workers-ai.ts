/**
 * The Workers AI binding (`env.AI`), made reachable from module code.
 *
 * Every other piece of config in this service is a var or a secret, which
 * Workers copies into `process.env` (see `worker.ts` § Why there is no `env`
 * plumbing). A binding is not: it is an object, it only ever arrives as the
 * `env` argument of a handler, and it has no `process.env` form. So
 * `worker.ts` hands it over here on every invocation, and the scorer reads it
 * back with `workersAi()`.
 *
 * Under the Node dev entry (`index.ts`) nothing calls `bindWorkersAi`, so
 * `workersAi()` is `undefined` and scoring falls back to Gemini when a key is
 * set, or is skipped when not — the same "unconfigured" path as before.
 */

/**
 * The one method we call. Typed structurally rather than by importing
 * `@cloudflare/workers-types`, for the same reason `worker.ts` types its
 * `ScheduledController` by hand.
 */
export interface WorkersAiBinding {
    run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

let binding: WorkersAiBinding | undefined;

/** Called by `worker.ts` with each handler's `env`. Idempotent. */
export function bindWorkersAi(env: unknown): void {
    const ai = typeof env === 'object' && env !== null && 'AI' in env ? env.AI : undefined;
    if (isWorkersAiBinding(ai)) binding = ai;
}

function isWorkersAiBinding(x: unknown): x is WorkersAiBinding {
    return typeof x === 'object' && x !== null && 'run' in x && typeof x.run === 'function';
}

export function workersAi(): WorkersAiBinding | undefined {
    return binding;
}

/** Test seam: install a fake binding, or clear it with `undefined`. */
export function setWorkersAiForTest(ai: WorkersAiBinding | undefined): void {
    binding = ai;
}
