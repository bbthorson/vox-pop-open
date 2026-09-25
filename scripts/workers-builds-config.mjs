#!/usr/bin/env node
/**
 * Read — and optionally fix — the Workers Builds trigger config for all five
 * Workers, so the one part of this repo's deploy path that lives outside the
 * repo is at least *asserted* from inside it.
 *
 * ## The problem this exists for
 *
 * Workers Builds settings (build command, deploy command, branch control and
 * build watch paths) live only in the Cloudflare dashboard:
 * `.github/workflows/deploy-workers.yml`'s standing complaint is that they are
 * "invisible to code review, unversioned, and impossible to gate on CI."
 *
 * Two concrete consequences, both already observed:
 *
 *   1. **Every branch push rebuilds all five Workers.** Non-production branch
 *      builds are enabled with NO watch paths, so a docs-only push rebuilds
 *      apps/web (the slowest), apps/public, apps/embed, the BFF and telephony.
 *      Besides the spend — the same class that exhausted the Actions quota in
 *      August and blocked this repo's own deploys for four days — it puts a
 *      spurious red ✗ on pull requests that cannot possibly have broken the
 *      Worker in question.
 *   2. **Deploy-command drift is invisible.** Each project's deploy command was
 *      changed from `npx wrangler deploy` to `npx wrangler versions upload` on
 *      2026-08-18, which is what stops Workers Builds promoting branch code to
 *      production. If one ever drifts back, Workers Builds would race the
 *      Actions deploy and win, because it does not wait for CI. Nothing in the
 *      repo would notice.
 *
 * `deploy-workers.yml`'s `decide()` function already encodes the correct
 * per-app patterns for (1). This script is the missing half: it puts those same
 * patterns under review here, and can push them to Cloudflare.
 *
 * ## Usage
 *
 *   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... \
 *     node scripts/workers-builds-config.mjs            # report drift only
 *     node scripts/workers-builds-config.mjs --apply    # write the watch paths
 *
 * Read-only by default: it prints the plan and changes nothing. The token needs
 * "Workers Scripts: Edit" (the same one `deploy-workers.yml` already uses).
 *
 * Exit codes: 0 in sync, 1 drift found, 2 usage or API error.
 *
 * ## Deliberately NOT wired into CI
 *
 * It needs a Cloudflare token and talks to a third-party API, so as a required
 * check it would fail this repo's PRs for reasons unrelated to the PR — exactly
 * the trap `ci.yml`'s header warns about. Run it after changing build config,
 * or when a Worker starts building when it should not.
 */

const API = 'https://api.cloudflare.com/client/v4';

/**
 * Inputs shared by every Worker's bundle.
 *
 * A transitive dependency bump can change nothing but `package-lock.json`,
 * which is the most shared input there is, so all five must watch it.
 *
 * `.github/**` is deliberately ABSENT. It is a build input for Actions, not for
 * Workers Builds — Cloudflare does not read the workflows, so watching them
 * would only reintroduce the rebuild-everything behaviour this fixes.
 */
const SHARED = ['packages/**', 'package.json', 'package-lock.json'];

/**
 * The intended watch paths, mirroring `decide()` in
 * `.github/workflows/deploy-workers.yml`. Workers are addressed by NAME here
 * and resolved to their Cloudflare tag at runtime; the tag is an immutable UUID
 * that nobody can read off a dashboard page without hunting, and hardcoding it
 * would rot silently if a Worker were ever recreated.
 */
const WORKERS = [
    { name: 'vox-pop-inbox', includes: ['apps/web/**', ...SHARED] },
    { name: 'vox-pop-public', includes: ['apps/public/**', ...SHARED] },
    { name: 'vox-pop-embed', includes: ['apps/embed/**', ...SHARED] },
    { name: 'vox-pop-api', includes: ['apps/vox-pop-api/**', ...SHARED] },
    { name: 'vox-pop-telephony', includes: ['apps/telephony/**', ...SHARED] },
];

function parseArgs(argv) {
    const args = { apply: false };
    for (let i = 2; i < argv.length; i += 1) {
        if (argv[i] === '--apply') args.apply = true;
        else {
            console.error(`Unknown argument: ${argv[i]}`);
            process.exit(2);
        }
    }
    return args;
}

const { apply } = parseArgs(process.argv);

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const apiToken = process.env.CLOUDFLARE_API_TOKEN;

if (!accountId || !apiToken) {
    console.error(
        'CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must both be set.\n' +
            'They are the same pair deploy-workers.yml uses; the token needs "Workers Scripts: Edit".',
    );
    process.exit(2);
}

/** Cloudflare wraps everything in {success, errors, result}; unwrap or throw. */
async function cf(path, init = {}) {
    const response = await fetch(`${API}/accounts/${accountId}${path}`, {
        ...init,
        headers: {
            Authorization: `Bearer ${apiToken}`,
            'Content-Type': 'application/json',
            ...(init.headers ?? {}),
        },
    });

    let body;
    try {
        body = await response.json();
    } catch {
        throw new Error(`${path}: HTTP ${response.status} with a non-JSON body`);
    }

    if (!response.ok || body.success === false) {
        const detail = (body.errors ?? []).map((e) => e.message).join('; ');
        throw new Error(`${path}: HTTP ${response.status}${detail ? ` — ${detail}` : ''}`);
    }
    return body.result;
}

/** Order-insensitive: Cloudflare does not promise to preserve the array order. */
function sameSet(a = [], b = []) {
    const norm = (xs) => [...xs].sort().join('\u0000');
    return norm(a) === norm(b);
}

const scripts = await cf('/workers/scripts');
const tagByName = new Map(scripts.map((s) => [s.id, s.tag]));

let drift = 0;
let failed = 0;

for (const worker of WORKERS) {
    const tag = tagByName.get(worker.name);
    if (!tag) {
        console.error(`✗ ${worker.name}: no such Worker in this account`);
        failed += 1;
        continue;
    }

    let triggers;
    try {
        triggers = await cf(`/builds/workers/${tag}/triggers`);
    } catch (error) {
        console.error(`✗ ${worker.name}: ${error.message}`);
        failed += 1;
        continue;
    }

    if (!triggers?.length) {
        console.log(`· ${worker.name}: no build triggers (not connected to Workers Builds)`);
        continue;
    }

    for (const trigger of triggers) {
        const label = `${worker.name} [${trigger.trigger_name ?? trigger.trigger_uuid}]`;

        // The drift that would silently restore branch-code-to-production
        // deploys. Reported, never auto-fixed: which command is correct depends
        // on whether this is the production or preview trigger, and getting it
        // wrong is the failure this whole setup exists to prevent.
        if (/wrangler\s+deploy\b/.test(trigger.deploy_command ?? '')) {
            console.error(
                `⚠ ${label}: deploy_command is "${trigger.deploy_command}" — it should be ` +
                    '"npx wrangler versions upload", or Workers Builds will race the Actions deploy and win.',
            );
            drift += 1;
        }

        if (sameSet(trigger.path_includes, worker.includes)) {
            console.log(`✓ ${label}: watch paths already scoped`);
            continue;
        }

        drift += 1;
        console.log(`${apply ? 'UPDATE' : 'WOULD UPDATE'}  ${label}`);
        console.log(`    from: ${JSON.stringify(trigger.path_includes ?? [])}`);
        console.log(`      to: ${JSON.stringify(worker.includes)}`);

        if (!apply) continue;

        try {
            await cf(`/builds/triggers/${trigger.trigger_uuid}`, {
                method: 'PATCH',
                body: JSON.stringify({ path_includes: worker.includes }),
            });
        } catch (error) {
            console.error(`✗ ${label}: ${error.message}`);
            failed += 1;
        }
    }
}

if (failed) {
    console.error(`\n${failed} call(s) failed.`);
    process.exit(2);
}

if (!drift) {
    console.log('\nEvery trigger matches the checked-in config.');
    process.exit(0);
}

if (!apply) {
    console.log(`\n${drift} trigger(s) differ. Re-run with --apply to write the watch paths.`);
    process.exit(1);
}

console.log('\nWatch paths written.');
process.exit(0);
