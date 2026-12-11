import { describe, it, expect } from 'vitest';
import type { InboxRow } from '@/db';
import {
    adjacentReplyIds,
    applyLocalChange,
    markLocalDirty,
    parseLocalDirty,
    reconcileCachedRow,
    serializeLocalDirty,
} from './inbox-cache';

/**
 * The `inbox_cache` merge rules.
 *
 * These are the tests the SQL cannot have: vitest can't reach `op-sqlite`, so
 * the reconciliation is written as a pure transformation over rows precisely so
 * that the interesting half — which locally-owned field survives a pull, and
 * when the flag protecting it is dropped — is covered here rather than only by
 * whatever a device happens to do.
 */

function row(overrides: Partial<InboxRow> = {}): InboxRow {
    return {
        id: 'reply-1',
        prompt_id: 'prompt-1',
        caller_uid: 'did:plc:caller',
        caller_label: 'Alice',
        audio_url: 'https://cdn.example/a.webm',
        duration_ms: 4200,
        transcript: null,
        summary: null,
        sentiment: null,
        energy_level: null,
        engagement_score: null,
        is_unread: 1,
        status: 'live',
        notes: null,
        local_dirty: null,
        created_at: 1_700_000_000_000,
        updated_at: 1_700_000_000_000,
        ...overrides,
    };
}

describe('parseLocalDirty / serializeLocalDirty', () => {
    it('round-trips known fields', () => {
        expect(parseLocalDirty(serializeLocalDirty(['status', 'notes']))).toEqual([
            'status',
            'notes',
        ]);
    });

    it('represents "clean" as null rather than an empty array literal', () => {
        expect(serializeLocalDirty([])).toBeNull();
        expect(parseLocalDirty(null)).toEqual([]);
    });

    it('normalizes to LOCAL_FIELDS order, so the stored form is stable', () => {
        // Written notes-first, read back in canonical order — otherwise two
        // devices that made the same two writes in different orders would store
        // different blobs.
        expect(parseLocalDirty('["notes","is_unread"]')).toEqual(['is_unread', 'notes']);
    });

    it('drops unknown and malformed entries instead of throwing', () => {
        // Degrading to "server-owned" is the safe direction: a refresh must not
        // fail because of a value written by a newer build.
        expect(parseLocalDirty('["status","who_knows",7]')).toEqual(['status']);
        expect(parseLocalDirty('not json')).toEqual([]);
        expect(parseLocalDirty('{"status":true}')).toEqual([]);
    });

    it('markLocalDirty is idempotent', () => {
        const once = markLocalDirty(null, 'status');
        expect(markLocalDirty(once, 'status')).toBe(once);
    });

    it('markLocalDirty accumulates fields', () => {
        expect(parseLocalDirty(markLocalDirty(markLocalDirty(null, 'notes'), 'is_unread'))).toEqual([
            'is_unread',
            'notes',
        ]);
    });
});

describe('applyLocalChange', () => {
    it('sets the value and flags the field', () => {
        const next = applyLocalChange(row(), 'status', 'archived');
        expect(next.status).toBe('archived');
        expect(parseLocalDirty(next.local_dirty)).toEqual(['status']);
    });

    it('does not mutate the input row', () => {
        const original = row();
        applyLocalChange(original, 'is_unread', 0);
        expect(original.is_unread).toBe(1);
        expect(original.local_dirty).toBeNull();
    });

    it('keeps flags from earlier writes to other fields', () => {
        const archived = applyLocalChange(row(), 'status', 'archived');
        const annotated = applyLocalChange(archived, 'notes', 'call back Tuesday');
        expect(parseLocalDirty(annotated.local_dirty)).toEqual(['status', 'notes']);
    });
});

describe('reconcileCachedRow', () => {
    it('takes the pull wholesale when nothing is cached', () => {
        const incoming = row({ is_unread: 0, status: 'archived', notes: 'from web' });
        expect(reconcileCachedRow(null, incoming)).toEqual(incoming);
    });

    it('takes the pull wholesale when the cached row is clean', () => {
        // This is the case the old unconditional `is_unread` carve-out got
        // wrong: read-state set on the web dashboard now reaches the device.
        const cached = row({ is_unread: 1, status: 'live', notes: null });
        const incoming = row({ is_unread: 0, status: 'archived', notes: 'from web' });
        expect(reconcileCachedRow(cached, incoming)).toEqual(incoming);
    });

    it('protects a dirty field the server has not caught up to, and keeps it flagged', () => {
        // Marked read on the device; a feed page that left the server before
        // that write still says unread. The dot must not come back.
        const cached = applyLocalChange(row({ is_unread: 1 }), 'is_unread', 0);
        const merged = reconcileCachedRow(cached, row({ is_unread: 1 }));
        expect(merged.is_unread).toBe(0);
        expect(parseLocalDirty(merged.local_dirty)).toEqual(['is_unread']);
    });

    it('still applies server-owned fields while protecting a dirty one', () => {
        const cached = applyLocalChange(row({ is_unread: 1 }), 'is_unread', 0);
        const merged = reconcileCachedRow(
            cached,
            row({ is_unread: 1, transcript: 'hi there', summary: 'a greeting' }),
        );
        expect(merged.is_unread).toBe(0);
        expect(merged.transcript).toBe('hi there');
        expect(merged.summary).toBe('a greeting');
    });

    it('clears the flag once the server agrees, so later server changes win', () => {
        const cached = applyLocalChange(row(), 'status', 'archived');
        const confirmed = reconcileCachedRow(cached, row({ status: 'archived' }));
        expect(confirmed.status).toBe('archived');
        expect(confirmed.local_dirty).toBeNull();

        // Now that it is clean, a restore performed on the web dashboard lands.
        expect(reconcileCachedRow(confirmed, row({ status: 'live' })).status).toBe('live');
    });

    it('treats absent notes and empty notes as agreement', () => {
        // The BFF omits `notes` entirely when there are none, which the wire
        // mapping turns into null; clearing the box produces ''. Same state — so
        // a cleared note must not stay dirty forever.
        const cached = applyLocalChange(row({ notes: 'draft' }), 'notes', '');
        const merged = reconcileCachedRow(cached, row({ notes: null }));
        expect(merged.local_dirty).toBeNull();
    });

    it('resolves each dirty field independently', () => {
        // Archive confirmed, notes not yet: one flag clears, the other holds.
        const cached = applyLocalChange(
            applyLocalChange(row(), 'status', 'archived'),
            'notes',
            'call back',
        );
        const merged = reconcileCachedRow(cached, row({ status: 'archived', notes: null }));
        expect(merged.status).toBe('archived');
        expect(merged.notes).toBe('call back');
        expect(parseLocalDirty(merged.local_dirty)).toEqual(['notes']);
    });

    it('does not mutate either argument', () => {
        const cached = applyLocalChange(row(), 'status', 'archived');
        const incoming = row({ status: 'live' });
        reconcileCachedRow(cached, incoming);
        expect(cached.status).toBe('archived');
        expect(incoming.status).toBe('live');
        expect(incoming.local_dirty).toBeNull();
    });
});

describe('adjacentReplyIds', () => {
    const ids = ['newest', 'middle', 'oldest'];

    it('reads prev as newer and next as older in a newest-first list', () => {
        expect(adjacentReplyIds(ids, 'middle')).toEqual({ prevId: 'newest', nextId: 'oldest' });
    });

    it('has no neighbour past either end', () => {
        expect(adjacentReplyIds(ids, 'newest')).toEqual({ prevId: null, nextId: 'middle' });
        expect(adjacentReplyIds(ids, 'oldest')).toEqual({ prevId: 'middle', nextId: null });
    });

    it('offers nothing for an id outside the list', () => {
        // A deep link, or a voicemail the current filter excludes — the pager
        // hides rather than jumping to an arbitrary end of the list.
        expect(adjacentReplyIds(ids, 'unknown')).toEqual({ prevId: null, nextId: null });
        expect(adjacentReplyIds([], 'newest')).toEqual({ prevId: null, nextId: null });
    });

    it('is a no-op for a single-item list', () => {
        expect(adjacentReplyIds(['only'], 'only')).toEqual({ prevId: null, nextId: null });
    });
});
