import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * An organization's own content (migration 0023): the prompt index and its
 * reverse pointer, the shared audience rollup, and shared notes and tags.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const {
    recordOrgPrompt,
    getOrgPromptOwnership,
    getOrgPromptOwnerships,
    listOrgPrompts,
    deleteOrgPrompts,
    recordOrgPersonReply,
    listOrgPeople,
    getOrgPersonNotes,
    setOrgPersonNotes,
} = await import('./org-content.js');

async function seedOrg(id: string): Promise<void> {
    await harness.db.query(
        `INSERT INTO organizations (id, name, slug, owner_id, created_at) VALUES ($1, $1, $1, 'owner-1', now())`,
        [id],
    );
}

beforeEach(async () => {
    await harness.reset();
    await seedOrg('org-a');
    await seedOrg('org-b');
});
afterAll(() => harness.close());

const T1 = new Date('2026-12-01T10:00:00.000Z');
const T2 = new Date('2026-12-02T10:00:00.000Z');

describe('org prompt index', () => {
    it('answers the reverse pointer for an org prompt, and nothing for a personal one', async () => {
        await recordOrgPrompt({ orgId: 'org-a', postId: 'p1', authorUid: 'u-1' });

        expect(await getOrgPromptOwnership('p1')).toEqual({ orgId: 'org-a', authorUid: 'u-1' });
        expect(await getOrgPromptOwnership('p-personal')).toBeNull();
    });

    it('keeps the first org a prompt was recorded for; a retried create is a no-op', async () => {
        await recordOrgPrompt({ orgId: 'org-a', postId: 'p1', authorUid: 'u-1' });
        await recordOrgPrompt({ orgId: 'org-b', postId: 'p1', authorUid: 'u-2' });

        expect(await getOrgPromptOwnership('p1')).toEqual({ orgId: 'org-a', authorUid: 'u-1' });
    });

    it('batches the reverse pointer', async () => {
        await recordOrgPrompt({ orgId: 'org-a', postId: 'p1', authorUid: 'u-1' });
        await recordOrgPrompt({ orgId: 'org-b', postId: 'p2', authorUid: 'u-2' });

        const map = await getOrgPromptOwnerships(['p1', 'p2', 'p3', 'p1']);
        expect([...map.keys()].sort()).toEqual(['p1', 'p2']);
        expect(map.get('p2')?.orgId).toBe('org-b');
    });

    it('pages one org, newest first, with a cursor that reaches the end exactly', async () => {
        for (const [i, id] of ['p1', 'p2', 'p3'].entries()) {
            await recordOrgPrompt({ orgId: 'org-a', postId: id, authorUid: 'u-1' });
            await harness.db.query('UPDATE org_prompts SET created_at = $1 WHERE post_id = $2', [
                new Date(T1.getTime() + i * 1000),
                id,
            ]);
        }
        await recordOrgPrompt({ orgId: 'org-b', postId: 'other', authorUid: 'u-2' });

        const first = await listOrgPrompts('org-a', 2);
        expect(first.items.map((i) => i.postId)).toEqual(['p3', 'p2']);
        expect(first.nextCursor).not.toBeNull();

        const second = await listOrgPrompts('org-a', 2, first.nextCursor!);
        expect(second.items.map((i) => i.postId)).toEqual(['p1']);
        expect(second.nextCursor).toBeNull();
    });

    it('starts from the top on a cursor it cannot read', async () => {
        await recordOrgPrompt({ orgId: 'org-a', postId: 'p1', authorUid: 'u-1' });
        expect((await listOrgPrompts('org-a', 10, 'garbage')).items).toHaveLength(1);
    });

    it('prunes deleted prompts', async () => {
        await recordOrgPrompt({ orgId: 'org-a', postId: 'p1', authorUid: 'u-1' });
        await deleteOrgPrompts(['p1']);
        expect(await getOrgPromptOwnership('p1')).toBeNull();
    });
});

describe('org audience rollup', () => {
    it('counts replies per person and per member, keeping the first reply time', async () => {
        await recordOrgPersonReply({ orgId: 'org-a', personUid: 'fan', memberUid: 'u-1', at: T1 });
        await recordOrgPersonReply({ orgId: 'org-a', personUid: 'fan', memberUid: 'u-2', at: T2 });
        await recordOrgPersonReply({ orgId: 'org-a', personUid: 'fan', memberUid: 'u-1', at: T2 });

        expect(await listOrgPeople('org-a')).toEqual([
            {
                personUid: 'fan',
                totalReplies: 3,
                firstReplyAt: T1.toISOString(),
                lastReplyAt: T2.toISOString(),
                memberCounts: { 'u-1': 2, 'u-2': 1 },
            },
        ]);
    });

    it('keeps each org to its own audience, most recent first', async () => {
        await recordOrgPersonReply({ orgId: 'org-a', personUid: 'old', memberUid: 'u-1', at: T1 });
        await recordOrgPersonReply({ orgId: 'org-a', personUid: 'new', memberUid: 'u-1', at: T2 });
        await recordOrgPersonReply({ orgId: 'org-b', personUid: 'elsewhere', memberUid: 'u-9', at: T2 });

        expect((await listOrgPeople('org-a')).map((p) => p.personUid)).toEqual(['new', 'old']);
    });

    it('does not lose a count to concurrent replies', async () => {
        await Promise.all(
            Array.from({ length: 5 }, () =>
                recordOrgPersonReply({ orgId: 'org-a', personUid: 'fan', memberUid: 'u-1', at: T1 }),
            ),
        );
        const [fan] = await listOrgPeople('org-a');
        expect(fan).toMatchObject({ totalReplies: 5, memberCounts: { 'u-1': 5 } });
    });
});

describe('org notes and tags', () => {
    it('reads empty defaults before anyone has written', async () => {
        expect(await getOrgPersonNotes('org-a', 'fan')).toEqual({ notes: '', tags: [] });
    });

    it('merge-writes, keeping the field left out, and stamps the last writer', async () => {
        await setOrgPersonNotes('org-a', 'fan', { notes: 'Called twice' }, 'u-1');
        await setOrgPersonNotes('org-a', 'fan', { tags: ['vip'] }, 'u-2');

        expect(await getOrgPersonNotes('org-a', 'fan')).toMatchObject({
            notes: 'Called twice',
            tags: ['vip'],
            updatedBy: 'u-2',
        });
    });

    it('clears a field with an empty value', async () => {
        await setOrgPersonNotes('org-a', 'fan', { notes: 'x', tags: ['a'] }, 'u-1');
        await setOrgPersonNotes('org-a', 'fan', { notes: '', tags: [] }, 'u-1');
        expect(await getOrgPersonNotes('org-a', 'fan')).toMatchObject({ notes: '', tags: [] });
    });

    it('keeps one org from reading another org’s notes', async () => {
        await setOrgPersonNotes('org-a', 'fan', { notes: 'secret' }, 'u-1');
        expect(await getOrgPersonNotes('org-b', 'fan')).toEqual({ notes: '', tags: [] });
    });

    it('goes when its org goes', async () => {
        await setOrgPersonNotes('org-a', 'fan', { notes: 'x' }, 'u-1');
        await recordOrgPrompt({ orgId: 'org-a', postId: 'p1', authorUid: 'u-1' });
        await harness.db.query(`DELETE FROM organizations WHERE id = 'org-a'`);
        expect(await getOrgPersonNotes('org-a', 'fan')).toEqual({ notes: '', tags: [] });
        expect(await getOrgPromptOwnership('p1')).toBeNull();
    });
});
