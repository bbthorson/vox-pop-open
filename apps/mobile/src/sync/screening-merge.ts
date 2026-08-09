import type { ScreeningRow } from '@/db';

/**
 * Reconciling a pulled allowlist against `screening_cache` — pure, so the
 * conflict policy is testable rather than emergent.
 *
 * Conflict resolution is **per-field last-write-wins on `updated_at`** (spec
 * § 3), with one guard in front of it. Both halves matter, and they answer
 * different failure modes:
 *
 * 1. **The unflushed-write guard.** A rule with a row still sitting in the
 *    outbox has a local edit the server has not accepted yet, so the server's
 *    copy is *known* to be behind. Timestamps cannot see this — the local edit
 *    and the stale server value may be minutes apart in either direction
 *    depending on when the pull was issued — so those ids are excluded from the
 *    pull outright and reconciled on the following pass, once the flush has
 *    made both sides agree. This is the same convergence-by-agreement rule
 *    `inbox-cache.ts` runs for `is_unread` / `status` / `notes`, expressed
 *    against the outbox instead of a `local_dirty` column, because screening
 *    already has a queue naming exactly the rows in question.
 *
 * 2. **Then LWW.** For everything else, each mergeable field takes whichever
 *    side's timestamp is later.
 *
 * ## What the timestamps actually are
 *
 * `ScreeningRuleRecord` carries no `updatedAt` (see `screening-wire.ts`), so
 * there is no server-side modification time to compare against. Incoming rows
 * are stamped with **the moment the pull request went out** — the latest instant
 * the server's answer is known to have held. That is not the same as "when the
 * server last changed this rule", and it is deliberately conservative in the
 * one direction that matters: a local edit made while the request was in flight
 * carries a later stamp and wins, instead of being overwritten by an answer
 * that predates it.
 *
 * What it cannot do is arbitrate two devices editing the same rule between
 * pulls — the second device's pull will simply take the server's copy, which by
 * then holds the first device's write. For a single-user allowlist that is the
 * right answer anyway; spec § 13 tracks revisiting LWW if contention appears.
 *
 * ## Per-field, on a row with one timestamp
 *
 * `screening_cache` stores one `updated_at` per row, not per column, so today
 * every mergeable field on a row resolves the same way. The merge is still
 * written as a per-field fold — `fieldUpdatedAt` is the seam where a per-column
 * stamp would land — because writing it per-row would bake the coarser policy
 * into the shape of the code and make the finer one a rewrite rather than an
 * accessor.
 */

/**
 * Columns either side may author.
 *
 * `id` / `owner_id` / `created_at` are identity and always come from the
 * server. `source` is server-assigned too — the input codec has no field for
 * it, so the device cannot express one (see `toRuleInput`).
 */
export const MERGEABLE_FIELDS = ['e164', 'label', 'action', 'expires_at'] as const;
export type MergeableField = (typeof MERGEABLE_FIELDS)[number];

export interface ScreeningMergeInput {
    /** What `screening_cache` holds right now. */
    cached: readonly ScreeningRow[];
    /** The pulled allowlist, already stamped with `requestedAt`. */
    incoming: readonly ScreeningRow[];
    /** Rule ids with an unflushed outbox write — see guard (1) above. */
    protectedIds: ReadonlySet<string>;
    /** When the pull request was issued. */
    requestedAt: number;
}

export interface ScreeningMergePlan {
    /** Rows to write. Excludes rows the pull left unchanged. */
    upserts: ScreeningRow[];
    /** Rule ids to drop locally — deleted on another device. */
    deleteIds: string[];
}

/**
 * When one field of a row was last written locally.
 *
 * The row's single `updated_at` today; the seam a per-column stamp would use.
 */
function fieldUpdatedAt(row: ScreeningRow, _field: MergeableField): number {
    return row.updated_at;
}

function valueOf(row: ScreeningRow, field: MergeableField): ScreeningRow[MergeableField] {
    return row[field];
}

/** Decide what a pull should write to `screening_cache`, and what it should remove. */
export function planScreeningMerge(input: ScreeningMergeInput): ScreeningMergePlan {
    const { cached, incoming, protectedIds, requestedAt } = input;

    const cachedById = new Map(cached.map((row) => [row.id, row] as const));
    const incomingIds = new Set(incoming.map((row) => row.id));

    const upserts: ScreeningRow[] = [];

    for (const server of incoming) {
        // Guard (1): an unflushed local write owns this rule until it lands.
        if (protectedIds.has(server.id)) continue;

        const local = cachedById.get(server.id);
        if (!local) {
            // Nothing cached — a rule this device has never seen, or one it
            // dropped. Either way the pull is the only opinion there is.
            upserts.push(server);
            continue;
        }

        const merged = mergeRule(local, server);
        // Skip a row the pull did not actually change, so a periodic sync of an
        // unchanging allowlist is zero writes rather than one per rule per pass.
        if (!differs(local, merged)) continue;
        upserts.push(merged);
    }

    const deleteIds = cached
        .filter((local) => {
            if (incomingIds.has(local.id)) return false;
            // An unflushed write includes a queued CREATE, whose rule the server
            // has never heard of. Deleting it here would destroy the write the
            // outbox is about to make.
            if (protectedIds.has(local.id)) return false;
            // Written after the request went out: the response predates it and
            // therefore cannot be evidence that the rule is gone. Same LWW
            // comparison as the field merge, applied to existence.
            if (local.updated_at > requestedAt) return false;
            return true;
        })
        .map((local) => local.id);

    return { upserts, deleteIds };
}

/**
 * Per-field LWW over one rule.
 *
 * Server-owned columns are taken wholesale; mergeable ones take the later side.
 * `updated_at` becomes the newer of the two so the merged row's stamp keeps
 * describing the freshest thing in it.
 */
function mergeRule(local: ScreeningRow, server: ScreeningRow): ScreeningRow {
    const merged: ScreeningRow = {
        ...server,
        updated_at: Math.max(local.updated_at, server.updated_at),
    };

    for (const field of MERGEABLE_FIELDS) {
        // Ties go to the server: a local stamp equal to the request time means
        // the write and the request are indistinguishable in order, and the
        // outbox guard above already covers the case where the local write has
        // definitely not reached the server.
        if (fieldUpdatedAt(local, field) > fieldUpdatedAt(server, field)) {
            assign(merged, field, valueOf(local, field));
        }
    }

    return merged;
}

/**
 * Written as a switch rather than `merged[field] = value` because the indexed
 * write does not narrow — TypeScript widens the union of every mergeable
 * column's type and rejects it, and the honest fix is not a cast.
 */
function assign(
    row: ScreeningRow,
    field: MergeableField,
    value: ScreeningRow[MergeableField],
): void {
    switch (field) {
        case 'e164':
            if (typeof value === 'string') row.e164 = value;
            return;
        case 'label':
            row.label = typeof value === 'string' ? value : null;
            return;
        case 'action':
            if (value === 'allow' || value === 'screen') row.action = value;
            return;
        case 'expires_at':
            row.expires_at = typeof value === 'number' ? value : null;
            return;
    }
}

/** Whether a merge produced anything worth writing. */
function differs(local: ScreeningRow, merged: ScreeningRow): boolean {
    return (
        local.e164 !== merged.e164 ||
        local.label !== merged.label ||
        local.action !== merged.action ||
        local.expires_at !== merged.expires_at ||
        local.owner_id !== merged.owner_id ||
        local.source !== merged.source ||
        local.created_at !== merged.created_at
    );
}
