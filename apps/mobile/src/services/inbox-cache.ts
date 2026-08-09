import type { InboxRow, ReplyInboxStatus } from '@/db';

/**
 * The `inbox_cache` merge rules — pure, so they are testable.
 *
 * **This module is pure** — no `op-sqlite`, no `react-native`, no `expo-*`, for
 * the same reason `reply-wire.ts` is: `vitest.config.ts` can only reach pure
 * modules, and the cache merge is exactly the logic worth covering. The
 * `InboxRow` import is `import type`, erased at compile time, so it does not
 * drag the DB handle in at runtime.
 *
 * ## Why locally-owned columns exist
 *
 * Most of a cached voicemail is a projection of what the BFF said: caller,
 * audio, transcript, summary. A pull can overwrite all of it safely, because
 * the device never authors any of it.
 *
 * Three columns are different — `is_unread`, `status`, `notes` are all written
 * BY the device, optimistically, before the matching request has landed.
 *
 * `upsertCached` used to hard-code that distinction: `is_unread` was left out of
 * its `ON CONFLICT DO UPDATE` clause (so a refetch could not resurrect a dot the
 * user had just cleared) while `status` was refreshed unconditionally, on the
 * stated grounds that "archiving only happens on web, so the wire is the only
 * source of `status`". Adding an archive affordance to the device retires that
 * premise, and the mechanism with it:
 *
 *   - `status` can no longer be blindly refreshed — a pull mid-archive would put
 *     the row straight back in the inbox.
 *   - It equally cannot be blindly protected. Doing that to `is_unread` already
 *     meant the server could never correct the field again: the local value won
 *     forever, even after the write it was protecting had succeeded, and even if
 *     the same account changed it on the dashboard. Fine for one boolean;
 *     unacceptable for free text a creator types on two devices.
 *
 * So the carve-out becomes explicit and temporary: {@link LOCAL_FIELDS} names
 * the columns the device may author, `local_dirty` records which of them are
 * currently holding an unconfirmed write, and {@link reconcileCachedRow}
 * protects exactly those and no others.
 *
 * ## The convergence rule
 *
 * A dirty field is cleared by AGREEMENT, not by the request returning 200.
 * That distinction is what makes an in-flight read harmless: a feed response
 * that left the server before our write can arrive after it, and if success
 * alone cleared the flag, that stale page would land on top of the optimistic
 * value and re-bold the row (the bug web's `cancelQueries` calls exist to
 * prevent). Instead:
 *
 *   - server value === local value → the server has caught up. Drop the flag;
 *     from here the field reconciles normally, so a change made on the web
 *     dashboard reaches the device.
 *   - server value !== local value → either our write hasn't landed yet or it
 *     failed. Keep the local value, keep the flag, try again next pull.
 *
 * Because a successful write makes the two agree on the following pull, this
 * converges without tracking request identity or per-field timestamps.
 */

/** Columns the device authors. Everything else on the row is server-owned. */
export const LOCAL_FIELDS = ['is_unread', 'status', 'notes'] as const;
export type LocalField = (typeof LOCAL_FIELDS)[number];

function isLocalField(value: unknown): value is LocalField {
    return typeof value === 'string' && (LOCAL_FIELDS as readonly string[]).includes(value);
}

/**
 * Narrow a stored `local_dirty` blob to known field names.
 *
 * Tolerant on purpose: a column written by a newer build (or hand-edited during
 * debugging) must not throw inside a refresh. Anything unrecognized is dropped,
 * which degrades to "this field is server-owned" — the safe direction.
 */
export function parseLocalDirty(raw: string | null | undefined): LocalField[] {
    if (!raw) return [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return [];
    }
    if (!Array.isArray(parsed)) return [];
    // De-duplicated and in `LOCAL_FIELDS` order, so the serialized form is
    // stable regardless of the order writes happened in.
    return LOCAL_FIELDS.filter((field) => parsed.some((entry) => isLocalField(entry) && entry === field));
}

/** The storable form. `null` rather than `'[]'` so "clean" is one value, not two. */
export function serializeLocalDirty(fields: readonly LocalField[]): string | null {
    return fields.length === 0 ? null : JSON.stringify(fields);
}

/** Add one field to a stored `local_dirty` blob. Idempotent. */
export function markLocalDirty(raw: string | null | undefined, field: LocalField): string | null {
    const next = parseLocalDirty(raw);
    if (next.includes(field)) return serializeLocalDirty(next);
    return serializeLocalDirty([...next, field]);
}

/**
 * One locally-owned field's value, normalized for comparison.
 *
 * `notes` needs it: the BFF omits the key entirely when there are no notes and
 * the wire mapping turns that into `null`, while clearing the field in the UI
 * produces `''`. Those are the same state, and treating them as different would
 * leave a cleared note permanently dirty.
 */
function comparable(row: InboxRow, field: LocalField): string | number {
    switch (field) {
        case 'is_unread':
            return row.is_unread ? 1 : 0;
        case 'status':
            return row.status;
        case 'notes':
            return row.notes ?? '';
    }
}

/** Copy one locally-owned field from `source` onto `target`. */
function carryOver(target: InboxRow, source: InboxRow, field: LocalField): void {
    switch (field) {
        case 'is_unread':
            target.is_unread = source.is_unread;
            return;
        case 'status':
            target.status = source.status;
            return;
        case 'notes':
            target.notes = source.notes;
            return;
    }
}

/**
 * Merge a freshly pulled row over its cached copy.
 *
 * The pulled row wins for everything except locally-owned fields still flagged
 * in the cached row's `local_dirty` — see the convergence rule above. Returns a
 * new object; neither argument is mutated.
 */
export function reconcileCachedRow(cached: InboxRow | null, incoming: InboxRow): InboxRow {
    // Nothing cached: the pull IS the truth, and there is no local write to
    // protect. This is also the only path a brand-new voicemail takes, which is
    // why its server-side read-state and status land intact.
    if (cached === null) return incoming;

    const dirty = parseLocalDirty(cached.local_dirty);
    if (dirty.length === 0) return incoming;

    const merged: InboxRow = { ...incoming };
    const stillDirty: LocalField[] = [];
    for (const field of dirty) {
        if (comparable(cached, field) === comparable(incoming, field)) continue;
        carryOver(merged, cached, field);
        stillDirty.push(field);
    }
    merged.local_dirty = serializeLocalDirty(stillDirty);
    return merged;
}

/**
 * Apply a locally-owned change to a row in memory, flagging it dirty.
 *
 * The SQL half lives in `inbox.ts`; this is the same transformation expressed
 * over a plain object so the flag bookkeeping is covered by tests rather than
 * only by whatever the device happens to do.
 */
export function applyLocalChange(
    row: InboxRow,
    field: 'is_unread',
    value: number,
): InboxRow;
export function applyLocalChange(row: InboxRow, field: 'status', value: ReplyInboxStatus): InboxRow;
export function applyLocalChange(row: InboxRow, field: 'notes', value: string): InboxRow;
export function applyLocalChange(
    row: InboxRow,
    field: LocalField,
    value: number | ReplyInboxStatus | string,
): InboxRow {
    const next: InboxRow = { ...row, local_dirty: markLocalDirty(row.local_dirty, field) };
    switch (field) {
        case 'is_unread':
            next.is_unread = Number(value);
            break;
        case 'status':
            next.status = value as ReplyInboxStatus;
            break;
        case 'notes':
            next.notes = String(value);
            break;
    }
    return next;
}

/**
 * The voicemails either side of `currentId` in an ordered list.
 *
 * Rows arrive newest-first, so `prevId` is the NEWER neighbour (up the list) and
 * `nextId` the older one. An id that isn't in the list — a deep link, or a row
 * the current filter excludes — yields two nulls rather than the ends of the
 * list, so the detail screen simply shows no pager instead of jumping somewhere
 * arbitrary.
 */
export function adjacentReplyIds(
    ids: readonly string[],
    currentId: string,
): { prevId: string | null; nextId: string | null } {
    const at = ids.indexOf(currentId);
    if (at === -1) return { prevId: null, nextId: null };
    return { prevId: ids[at - 1] ?? null, nextId: ids[at + 1] ?? null };
}
