import { describe, it, expect } from 'vitest';
import type { OutboxRow } from '@/db';
import { describeOutboxRow } from './describe';

/**
 * The stuck-writes screen's copy.
 *
 * Tested because the one row that most needs describing — a write stuck because
 * its payload is malformed — is also the one most likely to make a describer
 * throw, and a stuck row that crashes the screen listing it is unreachable and
 * undiscardable.
 */

function row(overrides: Partial<OutboxRow> = {}): OutboxRow {
    return {
        id: 1,
        entity: 'screening',
        op: 'upsert',
        entity_id: 'rule-1',
        payload: '{}',
        created_at: 1_700_000_000_000,
        attempts: 5,
        last_error: '400: Must be an E.164 phone number',
        ...overrides,
    };
}

const screeningPayload = JSON.stringify({
    id: 'rule-1',
    owner_id: 'uid-owner',
    e164: '+14155550101',
    label: 'Mom',
    action: 'allow',
    source: 'manual',
    expires_at: null,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
});

describe('describeOutboxRow', () => {
    it('names a screening rule by its label and number', () => {
        expect(describeOutboxRow(row({ payload: screeningPayload }))).toEqual({
            title: 'Screening rule',
            subject: 'Mom · +14155550101',
        });
    });

    it('falls back to the bare number when the rule is unlabelled', () => {
        const payload = JSON.stringify({ ...JSON.parse(screeningPayload), label: null });
        expect(describeOutboxRow(row({ payload })).subject).toBe('+14155550101');
    });

    it('names the fields a CRM write carried, not the target uid', () => {
        // The uid is an opaque identifier the user has never seen; which edit is
        // at risk is what they need to choose between retry and discard.
        const described = describeOutboxRow(
            row({
                entity: 'crm_enrichment',
                entity_id: 'wKq3xY8fPzUeR2mN',
                payload: JSON.stringify({ notes: 'hi', tags: ['investor'] }),
            }),
        );
        expect(described).toEqual({ title: 'Notes and tags', subject: 'notes, tags' });
    });

    it('describes deletes as the action the user took', () => {
        expect(describeOutboxRow(row({ op: 'delete' })).title).toBe('Removed a screening rule');
        expect(describeOutboxRow(row({ entity: 'crm_enrichment', op: 'delete' })).title).toBe(
            'Cleared notes and tags',
        );
    });

    it('distinguishes a promoted note from an ordinary edit', () => {
        // A stuck `merge` is the write that would get a device-only note off the
        // device for the first time — worth saying, because it is the one whose
        // failure leaves the note with no copy anywhere else.
        expect(describeOutboxRow(row({ entity: 'crm_enrichment', op: 'merge' })).title).toBe(
            'Notes saved before this contact was matched',
        );
    });

    it('degrades rather than throwing on a payload it cannot read', () => {
        // A malformed payload is one of the reasons a row gets stuck in the
        // first place, so this is the row that MUST still be listed.
        expect(describeOutboxRow(row({ payload: '{"e164":' }))).toEqual({
            title: 'Screening rule',
            subject: '',
        });
    });

    it('still describes a row from a build that queued something newer', () => {
        expect(describeOutboxRow(row({ entity: 'future_thing', entity_id: 'x-1' }))).toEqual({
            title: 'Unsaved change',
            subject: 'x-1',
        });
    });
});
