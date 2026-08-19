#!/usr/bin/env node
/**
 * Repoint provisioned Twilio numbers at a new telephony origin.
 *
 * ## Why this is needed to finish the Cloudflare migration
 *
 * `apps/telephony/src/lib/twilio-numbers.ts` writes the webhook URL onto each
 * number AT PURCHASE TIME:
 *
 *     voiceUrl: `${TELEPHONY_PUBLIC_BASE_URL}/webhooks/sip`
 *
 * That URL is stored by Twilio, on the number, forever. Changing the env var
 * only affects numbers bought AFTERWARDS — every number provisioned while
 * telephony ran on Cloud Run still points at the Cloud Run origin. So deleting
 * that service does not "retire" it; it silently breaks inbound calls on every
 * existing dedicated number, and the breakage shows up as callers hearing a
 * Twilio error rather than as anything in our own logs.
 *
 * Run this, verify, and only then decommission Cloud Run.
 *
 * ## Also update TELEPHONY_PUBLIC_BASE_URL
 *
 * The signature middleware (`middleware/twilio-signature.ts`) reconstructs the
 * signed URL from `TELEPHONY_PUBLIC_BASE_URL`. Twilio signs the URL it actually
 * called, so if the var and the stored webhook disagree, every webhook fails
 * signature validation — which looks identical to a leaked auth token. Move
 * both together: set the var on the Worker, run this, verify.
 *
 * ## Usage
 *
 *   TWILIO_ACCOUNT_SID=AC... TWILIO_AUTH_TOKEN=... \
 *     node scripts/repoint-twilio-webhooks.mjs \
 *       --from https://vox-pop-telephony-sfvude7xuq-uk.a.run.app \
 *       --to   https://telephony.voxpop.audio
 *
 * Dry by default — it prints the plan and changes nothing. Add `--apply` to
 * write. `--from` is a safety filter: only numbers whose voiceUrl starts with
 * it are touched, so a half-finished run is resumable and numbers pointed
 * somewhere unexpected are reported rather than silently rewritten.
 */

import twilio from 'twilio';

function parseArgs(argv) {
    const args = { apply: false };
    for (let i = 2; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--apply') args.apply = true;
        else if (arg === '--from') args.from = argv[++i];
        else if (arg === '--to') args.to = argv[++i];
        else {
            console.error(`Unknown argument: ${arg}`);
            process.exit(2);
        }
    }
    return args;
}

const { from, to, apply } = parseArgs(process.argv);

if (!from || !to) {
    console.error('Both --from and --to are required. See the header of this file.');
    process.exit(2);
}

const accountSid = process.env.TWILIO_ACCOUNT_SID;
const authToken = process.env.TWILIO_AUTH_TOKEN;
if (!accountSid || !authToken) {
    console.error('TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN must be set.');
    process.exit(2);
}

// Normalise so a trailing slash on either side can't produce `//webhooks/sip`
// or cause the prefix filter to miss.
const fromBase = from.replace(/\/$/, '');
const toBase = to.replace(/\/$/, '');

const client = twilio(accountSid, authToken);

const numbers = await client.incomingPhoneNumbers.list();
console.log(`Found ${numbers.length} provisioned number(s).\n`);

const planned = [];
const skipped = [];

for (const number of numbers) {
    const current = number.voiceUrl ?? '';
    if (current.startsWith(fromBase)) {
        planned.push({ number, next: current.replace(fromBase, toBase) });
    } else {
        skipped.push({ number, current });
    }
}

for (const { number, current } of skipped) {
    // Reported, never rewritten. A number pointing somewhere unexpected is a
    // fact worth seeing — it may be a manual override, or a second migration
    // half-done — and guessing at it is how you break the one number nobody
    // remembered was special.
    console.log(`SKIP  ${number.phoneNumber}  (voiceUrl does not match --from)`);
    console.log(`        current: ${current || '(unset)'}`);
}

for (const { number, next } of planned) {
    console.log(`${apply ? 'UPDATE' : 'WOULD UPDATE'}  ${number.phoneNumber}`);
    console.log(`        ${number.voiceUrl}`);
    console.log(`     -> ${next}`);
}

if (!apply) {
    console.log(`\nDry run. ${planned.length} number(s) would change, ${skipped.length} skipped.`);
    console.log('Re-run with --apply to write.');
    process.exit(0);
}

let failed = 0;
for (const { number, next } of planned) {
    try {
        await client.incomingPhoneNumbers(number.sid).update({ voiceUrl: next });
    } catch (error) {
        // Keep going: a partial success is resumable (the --from filter means
        // already-updated numbers are skipped on the next run), whereas
        // aborting midway leaves the set split with no record of where.
        failed += 1;
        console.error(`FAILED ${number.phoneNumber}: ${error instanceof Error ? error.message : error}`);
    }
}

console.log(`\nUpdated ${planned.length - failed} of ${planned.length}. Skipped ${skipped.length}.`);
if (failed > 0) {
    console.error(`${failed} failed — re-run to retry just those.`);
    process.exit(1);
}
