import { getSql, closeNeonPool, isNeonConfigured } from '../src/lib/neon.js';
import {
    selectedStore,
    getPromptAppStates,
    getVoicemailRouting,
    connectorConfigService,
    screeningService,
    hasSipEnrichment,
    isFcmTokenRegistered,
} from '../src/lib/ports/bindings.js';

/**
 * Read the backfilled data back **through the adapters**, not through SQL.
 *
 * ```bash
 * npm run verify:wave1:prod -w @vox-pop/api
 * ```
 *
 * ## Why this is not redundant with the backfill's own output
 *
 * The backfill reports what it *attempted*. This reports what the BFF can
 * actually serve — which is a different claim, and the gap between them is where
 * a migration hides its damage. Three things can be true at once: every insert
 * succeeded, every row is present, and every read returns null.
 *
 * The specific worry is `connector_configs.status`. It is a `jsonb` column, its
 * `updatedAt` was a Firestore `Timestamp` in the source document, and it goes
 * through `normaliseStatus()` on the way in and `ConnectorConfigRecordSchema` on
 * the way out. If that round trip is wrong, `getConfig` does not throw — it logs
 * and returns null, which the route renders as a 404. A connector that has
 * silently unconfigured itself is the exact failure this migration could produce
 * and the exact failure nothing else would notice until someone called the
 * phone number.
 *
 * Everything here is a read. It writes nothing and is safe to run repeatedly.
 */

let failures = 0;

function check(label: string, ok: boolean, detail: string): void {
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label.padEnd(34)} ${detail}`);
    if (!ok) failures++;
}

async function main(): Promise<void> {
    if (!isNeonConfigured()) {
        console.error('DATABASE_URL is not set or is not a postgres:// URI.');
        process.exitCode = 1;
        return;
    }

    // If this says `firebase`, everything below would silently verify the
    // wrong store — so it is asserted first rather than assumed.
    const store = selectedStore();
    console.log(`Wave 1 store: ${store}\n`);
    if (store !== 'postgres') {
        console.error('Expected the Postgres bindings to be selected. Aborting.');
        process.exitCode = 1;
        return;
    }

    const sql = getSql();

    console.log('Row counts:');
    const tables = [
        'users',
        'user_sip',
        'fcm_tokens',
        'prompt_app_state',
        'user_app_state',
        'voicemail_extensions',
        'connector_configs',
        'screening_rules',
    ];
    for (const table of tables) {
        // Table names come from the literal list above, never from input.
        const rows = (await sql.query(`SELECT count(*)::int AS n FROM ${table}`)) as { n: number }[];
        console.log(`  ${table.padEnd(22)} ${rows[0]?.n ?? 0}`);
    }

    console.log('\nReads through the adapters:');

    // --- connector_configs: the one that can fail quietly ---
    const configRows = (await sql`
        SELECT owner_id, connector_type FROM connector_configs
    `) as { owner_id: string; connector_type: string }[];
    for (const { owner_id, connector_type } of configRows) {
        const config = await connectorConfigService.getConfig(
            owner_id,
            connector_type as 'telephony',
        );
        check(
            `getConfig(${connector_type})`,
            config !== null,
            config
                ? `state=${config.status.state} enabled=${config.enabled} ` +
                      `status.updatedAt=${config.status.updatedAt?.toISOString() ?? 'unset'}`
                : 'returned null — schema validation failed, see the logged error above',
        );
    }

    // --- prompt_app_state ---
    const promptRows = (await sql`SELECT post_id FROM prompt_app_state`) as { post_id: string }[];
    const postIds = promptRows.map((r) => r.post_id);
    if (postIds.length > 0) {
        const states = await getPromptAppStates(postIds);
        check(
            'getPromptAppStates',
            states.size === postIds.length,
            [...states].map(([id, s]) => `${id}: ${s.replyCount} replies, ${s.status}`).join('; '),
        );
    }

    // --- voicemail routing ---
    const routingRows = (await sql`SELECT uid FROM user_app_state`) as { uid: string }[];
    for (const { uid } of routingRows) {
        const routing = await getVoicemailRouting(uid);
        check(
            'getVoicemailRouting',
            routing.defaultPromptId !== undefined || Object.keys(routing.extensions).length > 0,
            `default=${routing.defaultPromptId ?? 'unset'} ` +
                `extensions=${JSON.stringify(routing.extensions)}`,
        );
    }

    // --- fcm tokens: read one real token back through the scoped query ---
    const tokenRows = (await sql`SELECT uid, token FROM fcm_tokens LIMIT 1`) as {
        uid: string;
        token: string;
    }[];
    if (tokenRows[0]) {
        const { uid, token } = tokenRows[0];
        const registered = await isFcmTokenRegistered(uid, token);
        const leaks = await isFcmTokenRegistered('definitely-not-a-real-uid', token);
        check('isFcmTokenRegistered', registered && !leaks, `own=${registered} other-user=${leaks}`);
    }

    // --- the two empty tables: prove the query path works, not just that it returns nothing ---
    const someUid = ((await sql`SELECT uid FROM users LIMIT 1`) as { uid: string }[])[0]?.uid;
    if (someUid) {
        const rules = await screeningService.listRules(someUid);
        check('listRules', Array.isArray(rules), `${rules.length} rules (0 expected)`);
        const sip = await hasSipEnrichment(someUid);
        check('hasSipEnrichment', sip === false, `${sip} (false expected)`);
    }

    console.log(
        failures === 0
            ? '\nAll adapter reads succeeded.'
            : `\n${failures} check(s) FAILED — do not deploy.`,
    );
    if (failures > 0) process.exitCode = 1;
}

main()
    .catch((err) => {
        console.error(err);
        process.exitCode = 1;
    })
    .finally(() => closeNeonPool());
