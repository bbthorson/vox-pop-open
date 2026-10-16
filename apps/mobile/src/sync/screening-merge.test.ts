import { describe, it, expect } from 'vitest';
import type { ScreeningRow } from '@/db';
import { planScreeningMerge } from './screening-merge';

/**
 * The screening pull's conflict policy.
 *
 * These are the tests the SQL cannot have: vitest can't reach `op-sqlite`, so
 * the reconciliation is written as a pure plan over rows precisely so that the
 * interesting half — which side wins a field, and when a missing rule means
 * "deleted elsewhere" rather than "not created yet" — is covered here rather
 * than only by whatever a device happens to do.
 */

const T = 1_700_000_000_000;

function rule(overrides: Partial<ScreeningRow> = {}): ScreeningRow {
    return {
        id: 'rule-1',
        owner_id: 'uid-owner',
        e164: '+14155550101',
        label: 'Mom',
        action: 'allow',
        source: 'manual',
        expires_at: null,
        created_at: T,
        updated_at: T,
        ...overrides,
    };
}

function plan(input: {
    cached?: ScreeningRow[];
    incoming?: ScreeningRow[];
    protectedIds?: string[];
    requestedAt?: number;
}) {
    return planScreeningMerge({
        cached: input.cached ?? [],
        incoming: input.incoming ?? [],
        protectedIds: new Set(input.protectedIds ?? []),
        requestedAt: input.requestedAt ?? T + 1000,
    });
}

describe('planScreeningMerge — first contact', () => {
    it('inserts a rule the device has never seen', () => {
        const incoming = rule({ id: 'rule-new', updated_at: T + 1000 });
        expect(plan({ incoming: [incoming] })).toEqual({
            upserts: [incoming],
            deleteIds: [],
        });
    });

    it('writes nothing when the pull matches the cache', () => {
        // The common case: a periodic sync over an unchanged allowlist should
        // cost zero writes, not one per rule per pass.
        const cached = rule();
        const incoming = rule({ updated_at: T + 1000 });
        expect(plan({ cached: [cached], incoming: [incoming] })).toEqual({
            upserts: [],
            deleteIds: [],
        });
    });
});

describe('planScreeningMerge — last-write-wins', () => {
    it('takes the server value when the pull is newer than the local row', () => {
        const cached = rule({ action: 'allow', updated_at: T });
        const incoming = rule({ action: 'screen', updated_at: T + 5000 });

        const { upserts } = plan({ cached: [cached], incoming: [incoming] });

        expect(upserts).toHaveLength(1);
        expect(upserts[0].action).toBe('screen');
    });

    it('keeps a local edit made while the pull was in flight', () => {
        // The case the request-time stamp exists for: the response left the
        // server before the user changed the rule, so it cannot be evidence
        // about a value that did not exist when it was computed.
        //
        // Surviving looks like NOT BEING WRITTEN: every mergeable field resolves
        // to the value already in the cache, so there is nothing left to write.
        const requestedAt = T + 1000;
        const cached = rule({ action: 'screen', label: 'Blocked', updated_at: T + 2000 });
        const incoming = rule({ action: 'allow', label: 'Mom', updated_at: requestedAt });

        expect(plan({ cached: [cached], incoming: [incoming], requestedAt })).toEqual({
            upserts: [],
            deleteIds: [],
        });
    });

    it('keeps server-owned columns even when the local row is newer', () => {
        // `source` is server-assigned — the input codec has no field for it, so
        // a local row claiming `contact-sync` is a value the device could never
        // have made the server agree to.
        const requestedAt = T + 1000;
        const cached = rule({ source: 'contact-sync', action: 'screen', updated_at: T + 2000 });
        const incoming = rule({ source: 'manual', action: 'allow', updated_at: requestedAt });

        const { upserts } = plan({ cached: [cached], incoming: [incoming], requestedAt });

        expect(upserts[0].source).toBe('manual');
        expect(upserts[0].action).toBe('screen');
    });

    it('carries the newer of the two timestamps onto a merged row', () => {
        // The merge is only reached because a server-owned column changed; the
        // stamp must then describe the freshest thing in the row, which is the
        // local edit, not the pull that failed to override it.
        const requestedAt = T + 1000;
        const cached = rule({ action: 'screen', source: 'contact-sync', updated_at: T + 2000 });
        const incoming = rule({ action: 'allow', source: 'manual', updated_at: requestedAt });

        const { upserts } = plan({ cached: [cached], incoming: [incoming], requestedAt });

        expect(upserts[0].updated_at).toBe(T + 2000);
    });

    it('gives a tie to the server', () => {
        // Equal stamps mean the two writes are indistinguishable in order. The
        // outbox guard already covers the case where the local write definitely
        // has not landed, so there is nothing left here worth protecting.
        const cached = rule({ action: 'screen', updated_at: T + 1000 });
        const incoming = rule({ action: 'allow', updated_at: T + 1000 });

        const { upserts } = plan({ cached: [cached], incoming: [incoming] });

        expect(upserts[0].action).toBe('allow');
    });
});

describe('planScreeningMerge — the unflushed-write guard', () => {
    it('leaves a rule alone while its write is still queued', () => {
        // Timestamps cannot see this: the local edit may well be older than the
        // request that is about to overwrite it, and it is still the newer
        // intent because the server has not been told about it yet.
        const cached = rule({ action: 'screen', updated_at: T - 60_000 });
        const incoming = rule({ action: 'allow', updated_at: T + 1000 });

        const { upserts } = plan({
            cached: [cached],
            incoming: [incoming],
            protectedIds: ['rule-1'],
        });

        expect(upserts).toEqual([]);
    });

    it('does not delete a rule created offline that the server has never seen', () => {
        // The write that would be destroyed here is the CREATE itself — the
        // rule is absent from the pull precisely because it has not flushed.
        const cached = rule({ id: 'local-rule', updated_at: T - 60_000 });

        const { deleteIds } = plan({
            cached: [cached],
            incoming: [],
            protectedIds: ['local-rule'],
        });

        expect(deleteIds).toEqual([]);
    });
});

describe('planScreeningMerge — deletions', () => {
    it('drops a rule deleted on another device', () => {
        const cached = rule({ id: 'gone', updated_at: T });
        expect(plan({ cached: [cached], incoming: [], requestedAt: T + 1000 })).toEqual({
            upserts: [],
            deleteIds: ['gone'],
        });
    });

    it('keeps a rule written after the request went out', () => {
        // Same LWW comparison as the field merge, applied to existence: a
        // response computed before the row existed cannot say it is gone.
        const requestedAt = T + 1000;
        const cached = rule({ id: 'brand-new', updated_at: requestedAt + 500 });

        expect(plan({ cached: [cached], incoming: [], requestedAt }).deleteIds).toEqual([]);
    });
});
