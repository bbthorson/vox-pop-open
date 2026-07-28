import { describe, it, expect } from 'vitest';
import {
    PersonEnrichmentsService,
    personEnrichmentId,
    targetUidFromId,
    uidAlias,
} from './person-enrichments';
import type {
    PersonEnrichmentsDependencies,
    PersonEnrichmentUpdate,
} from '../ports/person-enrichments-dependencies';
import type { PersonEnrichmentRecord } from 'shared/types/records';
import { ValidationError } from 'shared/errors';

/**
 * Unit tests for PersonEnrichmentsService — the per-viewer CRM tier the
 * `/api/v1/people` route tests mock out wholesale, so nothing else exercises
 * these semantics.
 *
 * What matters here, in order:
 *
 *  1. **Viewer scoping.** The composite `(viewer, target)` doc id is the only
 *     thing keeping one creator's private notes about a person out of another
 *     creator's reads. It is asserted directly rather than assumed.
 *  2. **Merge-write.** Notes, tags and the display label are written by three
 *     independent editors in the same panel; a partial update must not clear
 *     the fields it omits.
 *  3. **Empty defaults, not misses.** The UI relies on `getNotes` returning
 *     `{ notes: '', tags: [], displayName: '' }` for an un-annotated person.
 */

function fakeDeps(initial: PersonEnrichmentRecord[] = []) {
    const store = new Map<string, PersonEnrichmentRecord>(initial.map((r) => [r.id, r]));

    const deps: PersonEnrichmentsDependencies = {
        async getEnrichment(viewerUid, targetUid) {
            return store.get(personEnrichmentId(viewerUid, targetUid)) ?? null;
        },
        async setEnrichment(viewerUid, targetUid, update: PersonEnrichmentUpdate) {
            const id = personEnrichmentId(viewerUid, targetUid);
            const existing = store.get(id) ?? { id };
            // Mirrors the Firestore binding: `undefined` means "leave alone",
            // '' is a real value (the viewer cleared the field).
            const next = { ...existing };
            if (update.notes !== undefined) next.notes = update.notes;
            if (update.tags !== undefined) next.tags = update.tags;
            if (update.displayName !== undefined) next.displayName = update.displayName;
            store.set(id, next);
        },
        async appendAlias(viewerUid, primaryUid, alias) {
            const id = personEnrichmentId(viewerUid, primaryUid);
            const existing = store.get(id) ?? { id };
            const aliases = new Set(existing.aliases ?? []);
            aliases.add(alias); // arrayUnion dedups
            store.set(id, { ...existing, aliases: [...aliases] });
        },
        async listViewerEnrichments(viewerUid) {
            const prefix = `${viewerUid}_`;
            return [...store.values()].filter((r) => r.id.startsWith(prefix));
        },
    };

    return { deps, store };
}

describe('personEnrichmentId / targetUidFromId', () => {
    it('round-trips a plain uid', () => {
        const id = personEnrichmentId('viewer-1', 'target-1');
        expect(id).toBe('viewer-1_target-1');
        expect(targetUidFromId('viewer-1', id)).toBe('target-1');
    });

    it('round-trips targets containing underscores and colons', () => {
        // `guest_sip` (the withheld-caller-ID sentinel) and the `local:{uuid}`
        // ids manual contacts will use both break a naive split on '_'.
        for (const target of ['guest_sip', 'local:8a7c-42', 'local:a_b:c']) {
            const id = personEnrichmentId('viewer-1', target);
            expect(targetUidFromId('viewer-1', id)).toBe(target);
        }
    });
});

describe('PersonEnrichmentsService.getNotes', () => {
    it('returns empty defaults rather than null for an un-annotated person', async () => {
        const { deps } = fakeDeps();
        const svc = new PersonEnrichmentsService(deps);
        // The panel renders this straight into its fields — a null here is a
        // crash, and a 404 would be a spurious error state.
        expect(await svc.getNotes('viewer-1', 'nobody')).toEqual({
            notes: '',
            tags: [],
            displayName: '',
        });
    });

    it('is scoped to the viewer', async () => {
        const { deps } = fakeDeps([
            { id: 'viewer-1_target-1', notes: 'mine', displayName: 'Jane' },
            { id: 'viewer-2_target-1', notes: 'theirs', displayName: 'J. Doe' },
        ]);
        const svc = new PersonEnrichmentsService(deps);

        expect(await svc.getNotes('viewer-1', 'target-1')).toMatchObject({
            notes: 'mine',
            displayName: 'Jane',
        });
        // Same target, different viewer: private notes stay private, and one
        // creator's label is not a fact about the account.
        expect(await svc.getNotes('viewer-2', 'target-1')).toMatchObject({
            notes: 'theirs',
            displayName: 'J. Doe',
        });
    });
});

describe('PersonEnrichmentsService.setNotes', () => {
    it('merge-writes: an omitted field is left untouched', async () => {
        const { deps } = fakeDeps([
            { id: 'viewer-1_target-1', notes: 'keep me', tags: ['vip'], displayName: 'Jane' },
        ]);
        const svc = new PersonEnrichmentsService(deps);

        await svc.setNotes('viewer-1', 'target-1', { tags: ['vip', 'guest'] });

        expect(await svc.getNotes('viewer-1', 'target-1')).toEqual({
            notes: 'keep me',
            tags: ['vip', 'guest'],
            displayName: 'Jane',
        });
    });

    it('clears the label on an empty string, distinct from omitting it', async () => {
        const { deps } = fakeDeps([{ id: 'viewer-1_target-1', displayName: 'Jane' }]);
        const svc = new PersonEnrichmentsService(deps);

        await svc.setNotes('viewer-1', 'target-1', { displayName: '' });

        expect((await svc.getNotes('viewer-1', 'target-1')).displayName).toBe('');
    });

    it('upserts when the viewer has never annotated this person', async () => {
        const { deps, store } = fakeDeps();
        const svc = new PersonEnrichmentsService(deps);

        await svc.setNotes('viewer-1', 'target-new', { displayName: 'Mystery caller' });

        expect(store.get('viewer-1_target-new')).toMatchObject({ displayName: 'Mystery caller' });
    });
});

describe('PersonEnrichmentsService.getDisplayNames', () => {
    it('maps targetUid → label in one pass, skipping blanks', async () => {
        const { deps } = fakeDeps([
            { id: 'viewer-1_target-1', displayName: 'Jane' },
            // Cleared label: must not appear, so callers can treat a miss and a
            // cleared field the same way.
            { id: 'viewer-1_target-2', displayName: '' },
            // Notes but no label.
            { id: 'viewer-1_target-3', notes: 'met at the meetup' },
            { id: 'viewer-1_guest_sip', displayName: 'Withheld callers' },
        ]);
        const svc = new PersonEnrichmentsService(deps);

        expect(await svc.getDisplayNames('viewer-1')).toEqual({
            'target-1': 'Jane',
            // The sentinel is a labellable row like any other, and its
            // underscore must survive the id round-trip.
            guest_sip: 'Withheld callers',
        });
    });

    it('never returns another viewer’s labels', async () => {
        const { deps } = fakeDeps([
            { id: 'viewer-1_target-1', displayName: 'Jane' },
            { id: 'viewer-2_target-1', displayName: 'Someone else' },
        ]);
        const svc = new PersonEnrichmentsService(deps);

        expect(await svc.getDisplayNames('viewer-1')).toEqual({ 'target-1': 'Jane' });
    });
});

describe('PersonEnrichmentsService.merge', () => {
    it('records the alternate as a uid: alias on the primary', async () => {
        const { deps, store } = fakeDeps();
        const svc = new PersonEnrichmentsService(deps);

        await svc.merge('viewer-1', 'primary-1', 'alt-2');

        expect(store.get('viewer-1_primary-1')?.aliases).toEqual([uidAlias('alt-2')]);
    });

    it('rejects a self-merge', async () => {
        const { deps } = fakeDeps();
        const svc = new PersonEnrichmentsService(deps);

        await expect(svc.merge('viewer-1', 'p-1', 'p-1')).rejects.toBeInstanceOf(ValidationError);
    });

    it('dedups a repeated merge', async () => {
        const { deps, store } = fakeDeps();
        const svc = new PersonEnrichmentsService(deps);

        await svc.merge('viewer-1', 'primary-1', 'alt-2');
        await svc.merge('viewer-1', 'primary-1', 'alt-2');

        expect(store.get('viewer-1_primary-1')?.aliases).toHaveLength(1);
    });
});

describe('PersonEnrichmentsService.getMergeMap', () => {
    it('includes only entries that actually carry aliases', async () => {
        const { deps } = fakeDeps([
            { id: 'viewer-1_p-1', aliases: ['uid:alt-2'] },
            { id: 'viewer-1_p-2', notes: 'no aliases here' },
            { id: 'viewer-1_p-3', aliases: [] },
            { id: 'viewer-2_p-9', aliases: ['uid:alt-9'] },
        ]);
        const svc = new PersonEnrichmentsService(deps);

        expect(await svc.getMergeMap('viewer-1')).toEqual({ 'p-1': ['uid:alt-2'] });
    });
});
