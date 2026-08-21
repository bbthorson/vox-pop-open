import type { MiddlewareHandler } from 'hono';
import { logger } from '../lib/logger.js';
import { errorEnvelope } from '../lib/error-envelope.js';

/**
 * Admin authorization for the internal operator console
 * (`specs/admin-dashboard.md` § 3.5).
 *
 * `requireAuth()` establishes **who**; this establishes **whether**. It is
 * mounted *after* `requireAuth()` on every `/api/v1/admin/*` route, never
 * instead of it — it reads the verified session that middleware put on the
 * context and does no verification of its own.
 *
 * ## Three rules, each of which is load-bearing
 *
 * **1. It requires a `did` claim.** A session with no verified DID is not an
 * admin session, whatever uid it carries. `sessionVerifier` accepts one
 * credential but three *doors* mint it — AT Protocol OAuth, phone OTP (what
 * apps/public gives responders), and the mobile handoff — and all three resolve
 * to a bare `{ uid }` with no marker of which. Gating on a claim that only the
 * OAuth path can set makes the door question moot instead of a caveat. A uid
 * allowlist would not: an operator's own uid is reachable through the OTP door
 * with nothing but their phone.
 *
 * **2. It answers 404, not 403.** A prober must not learn that
 * `/api/v1/admin/*` exists. The console treats any 404 from the admin surface
 * as "you are not an admin", so the two cases are indistinguishable from
 * outside and the console needs no special handling for either.
 *
 * **3. It is not `requireSystemAuth()`.** That authenticates a *deployable* via
 * a shared secret, carries no human identity, and can therefore produce no
 * audit trail. When the console triggers a system-tier operation, the BFF runs
 * it in-process; the browser never holds that secret.
 *
 * ## Why the allowlist is an environment variable
 *
 * `ADMIN_DIDS` is a comma-separated list, from Secret Manager in production and
 * `.env` locally. No Firebase, so the console's authorization path survives the
 * Firebase exit untouched; no network call on the auth path; and it rotates by
 * redeploy, which is minutes. The Firestore collection an earlier draft
 * proposed would work today and die with the migration — built twice. A roster
 * file on the `did.voxpop.audio` Pages site was more tempting (grants become
 * reviewed PRs) but puts an HTTP fetch on the authorization path and makes a
 * static-site deploy an admin-granting authority; revisit only with signature
 * verification.
 *
 * **Unset means no admins.** Never "all requests allowed" — the same
 * fail-closed posture `requireSystemAuth()` takes on a missing
 * `SYSTEM_AUTH_TOKEN`, and the behavior a misconfigured deploy depends on.
 *
 * There is deliberately **no startup log** saying which state is in force. An
 * earlier draft had one, and it fit badly: this service has two entry points,
 * and `worker.ts` documents at length why it runs no module-scope boot code —
 * so the line would have fired on the Node entry and stayed silent on the one
 * actually serving production. The per-request `logger.error` below answers the
 * same question ("did the secret mount?") at the only moment anyone asks it,
 * which is when an operator hits a 404 they did not expect.
 *
 * `index.ts` makes the comparable calls hard failures rather than logs, for the
 * same reason. An empty allowlist is not one of those: a console nobody can
 * reach is a legitimate state for a deployment that has no operators yet, and
 * refusing to boot over it would be wrong.
 *
 * There are no roles and no permission matrix, deliberately. A role system for
 * a console with one user will be wrong by the time it has three. When roles do
 * arrive they should come from the staff org's existing `owner`/`admin`/
 * `member` vocabulary rather than a new one.
 *
 * Revocation is a redeploy with the DID removed, plus revoking the session for
 * immediacy. **Do not add a caching layer**: there is nothing to cache, which
 * is the point.
 */

declare module 'hono' {
    interface ContextVariableMap {
        /**
         * The acting admin's verified DID, set only by {@link requireAdmin}.
         *
         * This is the identity the audit log records — a *person*, not a uid.
         * A handler that writes an audit entry reads it from here rather than
         * re-deriving it from the session, so there is exactly one answer to
         * "who did this" and it is the one the gate actually checked.
         */
        adminDid: string;
    }
}

/**
 * Split the raw env value into DIDs.
 *
 * Exported for tests and for the startup assertion below. Tolerant of
 * whitespace and trailing commas — a secret pasted from a console is the normal
 * way this value arrives, and a stray space must not silently drop an operator
 * from the allowlist.
 */
export function parseAdminDids(raw: string | undefined): string[] {
    if (!raw) return [];
    return raw
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
}

/**
 * Memoized parse, keyed on the raw string.
 *
 * The spec asks for "parsed once at startup"; keying the cache on the input
 * gets that (steady state is one string comparison per request) without a
 * `resetForTests` seam, and re-parses on its own if the value ever changes
 * under the process. A `let cached` guarded by a boolean would have needed the
 * seam and would have gone stale in exactly the tests that matter.
 */
let cachedRaw: string | undefined;
let cachedDids: string[] = [];

function adminDids(): string[] {
    const raw = process.env.ADMIN_DIDS;
    if (raw !== cachedRaw) {
        cachedRaw = raw;
        cachedDids = parseAdminDids(raw);
    }
    return cachedDids;
}

/** Is this DID allowed to operate the console? Empty allowlist ⇒ nobody. */
export function isAdminDid(did: string | undefined): boolean {
    if (!did) return false;
    return adminDids().includes(did);
}

/**
 * Reject anything that is not an allowlisted admin, indistinguishably.
 *
 * Every rejection is the same 404 with the same body. The log lines below
 * distinguish them for us — which is where that distinction belongs, since the
 * only party who needs it is the operator reading logs, not the caller.
 */
export const requireAdmin = (): MiddlewareHandler => {
    return async (c, next) => {
        const notFound = () => c.json(errorEnvelope(c, 'Not found'), 404);
        const requestId = c.get('requestId');

        const session = c.get('viewerSession');
        if (!session) {
            // Unreachable behind `requireAuth()`, which 401s first. Handled
            // anyway so that mounting this middleware alone can never be an
            // open door — the failure mode of a misordered route.
            logger.warn({ requestId }, '[admin-auth] no verified session on the context; refusing');
            return notFound();
        }

        // `VerifiedSession` carries claims as an index signature, so `did` is
        // `unknown` here. Narrowed rather than cast: the claim arrives from a
        // token, and "it verified" says nothing about the shape of a custom
        // claim inside it.
        const did = typeof session.did === 'string' && session.did ? session.did : undefined;
        if (!did) {
            logger.info(
                { requestId, uid: session.uid, audience: session.audience },
                '[admin-auth] session carries no verified DID; refusing',
            );
            return notFound();
        }

        if (adminDids().length === 0) {
            logger.error(
                { requestId },
                '[admin-auth] ADMIN_DIDS is unset — refusing every admin request (fail-closed)',
            );
            return notFound();
        }

        if (!isAdminDid(did)) {
            // At warn, and with the DID: someone holding a valid OAuth session
            // probing the admin surface is the one event here worth noticing,
            // and the DID is the only thing that makes it actionable.
            logger.warn(
                { requestId, did, method: c.req.method, path: c.req.path },
                '[admin-auth] DID is not on the allowlist; refusing',
            );
            return notFound();
        }

        c.set('adminDid', did);
        return next();
    };
};
