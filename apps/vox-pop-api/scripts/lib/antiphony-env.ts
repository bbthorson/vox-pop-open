import { appDidKeyHealth } from '../../src/lib/antiphony-service-auth.js';

/**
 * Why an operator script cannot reach Antiphony, or null when it can.
 *
 * Since #1166 the BFF signs every Antiphony call with the app DID's key
 * (`APP_DID_SIGNING_KEY`, a private JWK; `src/lib/antiphony-service-auth.ts`).
 * The scripts used to demand `ANTIPHONY_SERVICE_TOKEN` instead, which nothing
 * reads any more: a run with only the token passed the check and then failed
 * every upstream call, and a run with only the key was refused for no reason.
 */
export function antiphonyEnvProblem(): string | null {
    const key = appDidKeyHealth();
    if (!key.configured) {
        return 'APP_DID_SIGNING_KEY is required: the BFF signs Antiphony calls with the app DID key (the same Worker secret).';
    }
    if (!key.valid) return `APP_DID_SIGNING_KEY is set but unusable: ${key.error ?? 'invalid key'}.`;
    return null;
}
