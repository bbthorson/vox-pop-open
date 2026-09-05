#!/usr/bin/env node
/**
 * Grant (or revoke) an account's paid tier — the operator surface for
 * `PUT /api/v1/system/users/:uid/tier`.
 *
 * ## Why this is a script over an HTTP route, and not a Firestore edit
 *
 * `setUserTier()` is the ONLY writer of `UserRecord.tier`, and it is reachable
 * only through that system-auth route. Going through the route rather than the
 * admin SDK is the whole point — see `docs/feature-gates.md` § "How an account
 * becomes `creator_pro`". The route:
 *
 *   - **validates the tier** against `UserRecord`'s vocabulary. A hand-write can
 *     put `tier: 'paid'` in the doc, which is a real tier on a *different*
 *     record (`CallForwardingConfig.tier`) and silently grants nothing.
 *   - **writes the provenance cluster** — `tierSource`, `tierGrantedAt`,
 *     `tierGrantedBy` — in one go, so a mistaken grant stays distinguishable
 *     from a paid subscription. A Firebase console edit sets none of them.
 *   - **refuses an unknown uid**, so a typo can't merge-create an orphaned
 *     half-user carrying a paid entitlement.
 *   - **logs an audit line**, which until `apps/admin` exists is the only record
 *     of who granted what.
 *
 * This script is therefore deliberately thin: argument handling, a bearer
 * header, and error messages worth reading. When `apps/admin` lands it calls the
 * same endpoint and this keeps working (`specs/future/billing-stripe.md` § the
 * escape hatch).
 *
 * ## Usage
 *
 *     node scripts/grant-tier.mjs --uid <uid> --tier creator_pro
 *     node scripts/grant-tier.mjs --uid <uid> --tier free          # revoke
 *
 * `SYSTEM_AUTH_TOKEN_OPS` must be set — this script is the `ops` caller, and
 * `PUT /system/users/:uid/tier` names `ops` and nobody else. That is the whole
 * point of the caller split: a paid-tier grant is an operator action, so no
 * Worker's secret should carry it. Falls back to the legacy shared
 * `SYSTEM_AUTH_TOKEN`, which locally is the value `dev:stack` passes the BFF:
 *
 *     SYSTEM_AUTH_TOKEN=local-dev-system-secret-12345678 \
 *       node scripts/grant-tier.mjs --uid dev-test-user-001 --tier creator_pro
 *
 * Target selection is `--api-base`, else `VOXPOP_API_BASE_URL`, else
 * `http://localhost:8091` (the port `dev:stack` boots the BFF on; the Firestore
 * emulator owns :8080). **The default is local on purpose.** The common case for
 * running this is local gate testing, and a script whose no-flag invocation
 * writes a paid entitlement to production is one fat finger away from a support
 * ticket. Pointing at anything non-local is opt-in, and prompts before writing
 * unless `--yes` is passed.
 *
 * Exit codes: 0 = tier set, 1 = anything else.
 */

import { parseArgs } from 'node:util';
import { hostname, userInfo } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

/** Mirrors `SetTierSchema` in `adapters/inbound/rest/system-users.ts`. */
const TIERS = ['free', 'creator_pro'];

/**
 * Mirrors `requireSystemAuth`'s `SYSTEM_AUTH_TOKEN_MIN_LENGTH`. Checked here so
 * a too-short secret fails with the actual reason instead of the fail-closed
 * 503 the server returns, which reads like an outage rather than a config error.
 */
const TOKEN_MIN_LENGTH = 32;

const DEFAULT_API_BASE = 'http://localhost:8091';

const USAGE = `Grant or revoke an account's paid tier.

Usage:
  node scripts/grant-tier.mjs --uid <uid> --tier <${TIERS.join('|')}> [options]

Options:
  --uid <uid>           Firebase uid of the account to change   (required)
  --tier <tier>         ${TIERS.join(' | ')}                    (required)
  --granted-by <name>   Who is granting this. Recorded as \`tierGrantedBy\`.
                        Defaults to <user>@<host>.
  --api-base <url>      BFF base URL. Defaults to VOXPOP_API_BASE_URL, else
                        ${DEFAULT_API_BASE}.
  --yes                 Skip the confirmation prompt for a non-local target.
  --help                Show this message.

Environment:
  SYSTEM_AUTH_TOKEN_OPS The 'ops' caller's secret for the BFF's /api/v1/system/*
                        routes. Required (falls back to the legacy shared
                        SYSTEM_AUTH_TOKEN). Must be at least ${TOKEN_MIN_LENGTH}
                        characters.

Examples:
  SYSTEM_AUTH_TOKEN=local-dev-system-secret-12345678 \\
    node scripts/grant-tier.mjs --uid dev-test-user-001 --tier creator_pro

  SYSTEM_AUTH_TOKEN_OPS=$(gcloud secrets versions access latest --secret=SYSTEM_AUTH_TOKEN_OPS) \\
  VOXPOP_API_BASE_URL=https://vox-pop-api-xxxxxxxxx.us-east4.run.app \\
    node scripts/grant-tier.mjs --uid <uid> --tier creator_pro --granted-by brad
`;

/** Print to stderr and exit non-zero. Every failure path in here ends up here. */
function fail(message, hint) {
    console.error(`✗ ${message}`);
    if (hint) console.error(`  ${hint}`);
    process.exit(1);
}

let args;
try {
    ({ values: args } = parseArgs({
        options: {
            uid: { type: 'string' },
            tier: { type: 'string' },
            'granted-by': { type: 'string' },
            'api-base': { type: 'string' },
            yes: { type: 'boolean', default: false },
            help: { type: 'boolean', default: false },
        },
        strict: true,
    }));
} catch (err) {
    // parseArgs throws on an unknown flag — show the usage rather than a stack.
    console.error(`✗ ${err.message}\n`);
    console.error(USAGE);
    process.exit(1);
}

if (args.help) {
    console.log(USAGE);
    process.exit(0);
}

// ── Validate everything locally before spending a round trip ────────────────

if (!args.uid) fail('Missing --uid', `Usage: node scripts/grant-tier.mjs --uid <uid> --tier <${TIERS.join('|')}>`);
if (!args.tier) fail('Missing --tier', `Expected one of: ${TIERS.join(', ')}`);

// Mirrors `UidSchema` on the route. Catching it here turns a 400 with a Zod
// issue array into one readable line.
if (args.uid.length > 128 || args.uid.includes('/')) {
    fail(`Invalid --uid: ${JSON.stringify(args.uid)}`, 'A uid is 1–128 characters and contains no slashes.');
}

if (!TIERS.includes(args.tier)) {
    // `paid` is called out specifically because it is a real tier on a
    // DIFFERENT record (`CallForwardingConfig.tier`), so it looks right and is
    // the documented likely-wrong value. See docs/feature-gates.md.
    const hint =
        args.tier === 'paid'
            ? "`paid` is CallForwardingConfig's vocabulary, not UserRecord's — you want `creator_pro`."
            : `Expected one of: ${TIERS.join(', ')}`;
    fail(`Invalid --tier: ${JSON.stringify(args.tier)}`, hint);
}

const token = (process.env.SYSTEM_AUTH_TOKEN_OPS ?? process.env.SYSTEM_AUTH_TOKEN)?.trim();
if (!token) {
    fail(
        'SYSTEM_AUTH_TOKEN_OPS is not set',
        'It is the `ops` caller\'s secret for the BFF\'s /api/v1/system/* routes (the legacy shared SYSTEM_AUTH_TOKEN still works). See docs/system-api.md § Per-caller secrets.',
    );
}
if (token.length < TOKEN_MIN_LENGTH) {
    fail(
        `The system-auth secret is too short (${token.length} chars, minimum ${TOKEN_MIN_LENGTH})`,
        'The BFF fail-closes with a 503 on a short secret, so this would not have worked.',
    );
}

const apiBase = (args['api-base'] ?? process.env.VOXPOP_API_BASE_URL ?? DEFAULT_API_BASE).replace(/\/+$/, '');

let target;
try {
    target = new URL(apiBase);
} catch {
    fail(`Invalid API base URL: ${JSON.stringify(apiBase)}`, 'Expected something like https://host or http://localhost:8091.');
}

/**
 * `grantedBy` is required by the route and free text by design — there is no
 * admin identity model yet, so the honest thing to record is whatever the
 * operator names themselves. Defaulting to `<user>@<host>` keeps the documented
 * two-flag invocation working without ever writing an *unattributed*
 * entitlement, which is the state `tierSource` exists to prevent.
 */
const grantedBy = (args['granted-by'] ?? `${userInfo().username}@${hostname()}`).slice(0, 128);

const { uid, tier } = args;
const isRevoke = tier === 'free';
const verb = isRevoke ? 'Revoke' : 'Grant';

// ── Confirm before writing to anything that isn't local ─────────────────────

const isLocal = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(target.hostname);

if (!isLocal && !args.yes) {
    console.log(`${verb} tier on a NON-LOCAL target:`);
    console.log(`  host:       ${target.origin}`);
    console.log(`  uid:        ${uid}`);
    console.log(`  tier:       ${tier}`);
    console.log(`  grantedBy:  ${grantedBy}`);
    console.log('');

    if (!stdin.isTTY) {
        fail('Refusing to write to a non-local target without confirmation', 'Pass --yes to confirm in a non-interactive shell.');
    }

    const rl = createInterface({ input: stdin, output: stdout });
    const answer = await rl.question('Type "yes" to continue: ');
    rl.close();
    if (answer.trim().toLowerCase() !== 'yes') {
        console.error('✗ Aborted.');
        process.exit(1);
    }
}

// ── The write ───────────────────────────────────────────────────────────────

const url = `${apiBase}/api/v1/system/users/${encodeURIComponent(uid)}/tier`;

let res;
try {
    res = await fetch(url, {
        method: 'PUT',
        headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
        },
        body: JSON.stringify({ tier, grantedBy }),
    });
} catch (err) {
    fail(
        `Could not reach the BFF at ${apiBase}`,
        isLocal
            ? `Is it running? PORT=8091 VOXPOP_USE_EMULATOR=true npm run dev -w @vox-pop/api  (${err.message})`
            : err.message,
    );
}

// Every BFF response is the envelope `{ success, data }` or
// `{ success, error, requestId }` — but a proxy or a cold container can still
// hand back non-JSON, so parse defensively rather than assuming the contract.
let body = null;
const raw = await res.text();
if (raw) {
    try {
        body = JSON.parse(raw);
    } catch {
        // Leave `body` null; the status-code branches below still produce a
        // useful message, and the raw text is shown as a last resort.
    }
}

if (!res.ok) {
    const serverMessage = body?.error?.message;

    /**
     * A 404 has two completely different causes here, and telling an operator
     * the wrong one sends them hunting the wrong thing.
     *
     *   - The ROUTE is missing — the BFF running at this host predates the
     *     endpoint. Hono has no custom `notFound` handler (see `app.ts`), so an
     *     unmatched path falls through to its default plain-text `404 Not
     *     Found`, which does not parse as our envelope.
     *   - The USER is missing — the handler ran and refused, returning the
     *     error envelope with a real message.
     *
     * So: an unparseable 404 body means the endpoint isn't deployed. This is
     * not hypothetical — `PUT /:uid/tier` landed in #870, and a BFF deployed
     * before that will 404 every grant.
     */
    const routeMissing = res.status === 404 && !body;

    // Status-specific hints: each of these has exactly one likely cause, and
    // saying so beats making the operator go read the middleware.
    const hints = {
        401: 'SYSTEM_AUTH_TOKEN does not match the value the BFF is running with.',
        404: routeMissing
            ? `The BFF at ${target.origin} has no PUT /api/v1/system/users/:uid/tier route — it is running a build from before that endpoint landed. Deploy the BFF, then retry.`
            : `No account with uid ${JSON.stringify(uid)}. A grant deliberately will not create one — check the uid.`,
        429: 'Rate limited (the write preset allows 10 per 15 min). Wait and retry.',
        503: 'The BFF has no SYSTEM_AUTH_TOKEN configured, so it is refusing all system-auth requests.',
    };
    fail(
        `${verb.toLowerCase()} failed — HTTP ${res.status}${serverMessage ? `: ${serverMessage}` : ''}`,
        hints[res.status] ?? (serverMessage ? undefined : raw || undefined),
    );
}

if (body?.success !== true) {
    fail(`Unexpected response from ${url}`, raw || '(empty body)');
}

const granted = body.data ?? {};
console.log(`✓ ${isRevoke ? 'Revoked' : 'Granted'} tier "${granted.tier ?? tier}" for uid ${granted.uid ?? uid}`);
console.log(`  host:       ${target.origin}`);
console.log(`  grantedBy:  ${grantedBy}`);
console.log(`  tierSource: manual_grant`);
