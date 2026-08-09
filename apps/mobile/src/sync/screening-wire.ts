import { z } from 'zod';
import type { ScreeningRow } from '@/db';
import { toEpochMs } from '@/services/reply-wire';

/**
 * The screening wire contract, in both directions.
 *
 * Canonical home is the BFF (`ScreeningRuleRecordSchema` in
 * `packages/shared/types/records.ts`, served at `/api/v1/users/me/screening`).
 * This is mobile's mirror of it, for the same reason `reply-wire.ts` mirrors
 * `ComposedReplyView`: the server schema transforms timestamps into `Date`
 * through Firestore helpers that do not survive JSON and cannot be imported
 * onto a device. Keep it honest against that schema when it moves.
 *
 * **This module is pure** — no `op-sqlite`, no `react-native`. The `ScreeningRow`
 * import is `import type` and erased at compile time.
 *
 * ## One thing the record does NOT carry: `updatedAt`
 *
 * `ScreeningRuleRecordSchema` has `createdAt` and no `updatedAt`, so a pulled
 * rule cannot say when the server last changed it. The pull therefore stamps
 * every incoming row with the time the REQUEST WENT OUT — the latest moment the
 * server's answer is known to have been true — and compares that against the
 * cache's own `updated_at`. See `screening-merge.ts` for what that buys and
 * where it is imprecise.
 */

/** The BFF serializes Firestore timestamps as ISO strings; epoch-ms also parses. */
const WireTimestamp = z.union([z.string(), z.number()]);

/** One `ScreeningRuleRecord` as it arrives over HTTP. */
export const ScreeningRuleWireSchema = z.object({
    id: z.string(),
    ownerId: z.string(),
    e164: z.string(),
    action: z.enum(['allow', 'screen']),
    source: z.enum(['manual', 'contact-sync', 'callback']),
    label: z.string().nullish(),
    expiresAt: WireTimestamp.nullish(),
    createdAt: WireTimestamp,
});
export type ScreeningRuleWire = z.infer<typeof ScreeningRuleWireSchema>;

/** `GET /api/v1/users/me/screening` — the whole allowlist, newest first. */
export const ScreeningRuleListSchema = z.array(ScreeningRuleWireSchema);

/**
 * The enqueued payload of a `screening` / `upsert` outbox row.
 *
 * `services/screening.ts` enqueues the `ScreeningRow` it just wrote to the
 * cache, so this is that row's shape — snake_case, epoch-ms — read back out of
 * SQLite as JSON. Parsed rather than cast: the payload column is a boundary
 * like any other, and a row written by an older build is exactly the kind of
 * thing that should fail loudly into `last_error` instead of reaching `fetch`
 * as an `undefined`.
 */
export const ScreeningRowPayloadSchema = z.object({
    id: z.string(),
    owner_id: z.string(),
    e164: z.string(),
    action: z.enum(['allow', 'screen']),
    source: z.enum(['manual', 'contact-sync', 'callback']),
    label: z.string().nullish().transform((v) => v ?? null),
    expires_at: z.number().nullish().transform((v) => v ?? null),
    created_at: z.number(),
    updated_at: z.number(),
});
export type ScreeningRowPayload = z.infer<typeof ScreeningRowPayloadSchema>;

/** Project a pulled rule onto a `screening_cache` row. */
export function toScreeningRow(wire: ScreeningRuleWire, updatedAt: number): ScreeningRow {
    return {
        id: wire.id,
        owner_id: wire.ownerId,
        e164: wire.e164,
        label: wire.label ?? null,
        action: wire.action,
        source: wire.source,
        expires_at: wire.expiresAt == null ? null : toEpochMs(wire.expiresAt),
        created_at: toEpochMs(wire.createdAt),
        updated_at: updatedAt,
    };
}

/**
 * The request body for `POST /users/me/screening` and
 * `PATCH /users/me/screening/{ruleId}` — `ScreeningRuleInputSchema` and its
 * `.partial()`, which accept the same four fields.
 *
 * **`source` is deliberately absent.** The input schema does not take it: the
 * BFF stamps `manual` on anything created through the API, and the other two
 * provenances (`contact-sync`, `callback`) are written by server-side callers
 * going through the service directly. So a rule the device created with a
 * different `source` will come back `manual` on the next pull, and the pull is
 * right — the device is not one of those writers.
 */
export function toRuleInput(row: ScreeningRowPayload): {
    e164: string;
    label: string | null;
    action: 'allow' | 'screen';
    expiresAt: number | null;
} {
    return {
        e164: row.e164,
        label: row.label,
        action: row.action,
        // Epoch-ms; the codec's union accepts a number or an ISO string and
        // refuses anything `new Date()` can't parse.
        expiresAt: row.expires_at,
    };
}
