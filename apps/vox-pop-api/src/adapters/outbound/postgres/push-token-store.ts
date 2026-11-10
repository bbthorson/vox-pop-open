import { z } from 'zod';
import { PushDeviceSchema, type PushDevice, type PushDeviceKind } from 'shared/api-codecs';
import { getSql } from '../../../lib/neon.js';
import { parseRows } from '../../../lib/sql-rows.js';

/**
 * Per-user push device registry — Postgres `push_tokens`.
 *
 * A row per (uid, kind, token): an Expo push token from the mobile app, or a
 * browser Web Push subscription (its endpoint plus the `p256dh` / `auth` keys
 * needed to encrypt to it). It replaced `fcm_tokens` when push stopped going
 * through FCM from this service (`migrations/0013_push_devices.sql`).
 *
 * **The idempotence is the contract.** Registering a device twice is a no-op and
 * removing an absent one does not error; `ON CONFLICT DO NOTHING` and a
 * `DELETE` that matches nothing give both. The callers (`notifications.ts`, the
 * best-effort sender's pruning) treat them as fire-and-forget with no error path.
 *
 * A web subscription that is re-registered with *new keys* under the same
 * endpoint (the browser rotated them) replaces the old keys: stale keys would
 * encrypt to nothing the browser can read.
 */


/**
 * Most devices one user may have registered. Every reply fans out one outbound
 * request per row, so an uncapped registry lets one account turn each reply
 * into as many requests as it cared to register endpoints.
 */
export const MAX_PUSH_DEVICES_PER_USER = 20;

export async function registerPushDevice(uid: string, device: PushDevice): Promise<void> {
    if (device.kind === 'expo') {
        await getSql()`
            INSERT INTO push_tokens (uid, kind, token)
            VALUES (${uid}, 'expo', ${device.token})
            ON CONFLICT (uid, kind, token) DO NOTHING
        `;
    } else {
        await getSql()`
            INSERT INTO push_tokens (uid, kind, token, keys)
            VALUES (${uid}, 'web', ${device.token}, ${JSON.stringify(device.keys)}::jsonb)
            ON CONFLICT (uid, kind, token) DO UPDATE SET keys = EXCLUDED.keys
        `;
    }
    // Over the cap, the oldest registrations go. Evicting rather than rejecting
    // keeps registration the fire-and-forget no-op its callers assume, and the
    // oldest row is the likeliest to be a browser profile or handset that no
    // longer exists. The device just registered is never the one evicted.
    await getSql()`
        DELETE FROM push_tokens
        WHERE uid = ${uid}
          AND NOT (kind = ${device.kind} AND token = ${device.token})
          AND (kind, token) IN (
              SELECT kind, token FROM push_tokens
              WHERE uid = ${uid} AND NOT (kind = ${device.kind} AND token = ${device.token})
              ORDER BY created_at DESC, kind, token
              OFFSET ${MAX_PUSH_DEVICES_PER_USER - 1}
          )
    `;
}

export async function disablePushDevice(uid: string, kind: PushDeviceKind, token: string): Promise<void> {
    await getSql()`
        DELETE FROM push_tokens
        WHERE uid = ${uid} AND kind = ${kind} AND token = ${token}
    `;
}

/**
 * Drop every push device for a uid, so nothing is pushed to a deactivated
 * account's devices. A device registers again on its next sign-in, which a
 * deactivated account cannot make.
 */
export async function deleteAllPushDevices(uid: string): Promise<void> {
    await getSql()`DELETE FROM push_tokens WHERE uid = ${uid}`;
}

const DeviceRowSchema = z.object({
    kind: z.enum(['expo', 'web']),
    token: z.string(),
    keys: z.object({ p256dh: z.string(), auth: z.string() }).nullable(),
});

/**
 * Every device registered for `uid`, for a push fan-out.
 *
 * Ordered so the list is stable between calls; the sender indexes its results
 * positionally when it prunes dead devices.
 */
export async function listPushDevices(uid: string): Promise<PushDevice[]> {
    const rows = parseRows(
        DeviceRowSchema,
        await getSql()`
            SELECT kind, token, keys FROM push_tokens
            WHERE uid = ${uid}
            ORDER BY created_at, kind, token
        `,
    );
    // Re-validate through the wire schema so a device row is always a legal
    // `PushDevice` (the table CHECK already ties `keys` to `kind = 'web'`).
    //
    // A row that fails is dropped, not thrown: the schema is stricter than it
    // was when some rows were written (web endpoints are now limited to known
    // push services), and one stale row must neither be sent to nor take the
    // user's other devices down with it.
    return rows.flatMap((row) => {
        const parsed = PushDeviceSchema.safeParse(row.kind === 'web' ? row : { kind: row.kind, token: row.token });
        return parsed.success ? [parsed.data] : [];
    });
}

/**
 * Is this device currently registered for `uid`?
 *
 * Scoped by `uid` as well as the token: the browser calls this to decide whether
 * to show notifications as enabled, and answering "yes" because *somebody* has
 * that token would be both wrong and a small information leak.
 */
export async function isPushDeviceRegistered(uid: string, kind: PushDeviceKind, token: string): Promise<boolean> {
    const rows = await getSql()`
        SELECT 1 FROM push_tokens
        WHERE uid = ${uid} AND kind = ${kind} AND token = ${token}
    `;
    return rows.length > 0;
}
