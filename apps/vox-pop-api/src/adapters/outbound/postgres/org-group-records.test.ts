import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * PGlite integration tests for Atmosphere Groups Phase 6 Milestone 2
 * (migration 0033): remote-post columns on `org_prompts`, `org_remote_replies`,
 * and `org_group_write_queue`.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const {
    recordOrgPrompt,
    setOrgPromptReplySpaceUri,
    getOrgPromptOwnership,
    listOrgPrompts,
    recordOrgRemoteReply,
    getOrgRemoteReply,
    getOrgRemoteRepliesByUris,
    listOrgRemoteRepliesByAuthor,
    deleteOrgRemoteReply,
    enqueueOrgGroupWrite,
    listOrgGroupWrites,
    markOrgGroupWriteAttempt,
    claimOrgGroupWrite,
    finishOrgGroupWrite,
    getOrgGroupWrite,
    listOrgIdsWithGroupWrites,
    listOrgRemoteReplies,
    listQueuedOrgRepliesByAuthor,
    countOrgGroupWrites,
} = await import('./org-content.js');
const { upsertOrgGroup, updateOrgGroupSessionStatus } = await import('./organization-groups.js');

async function seedOrg(id: string): Promise<void> {
    await harness.db.query(
        `INSERT INTO organizations (id, name, slug, owner_id, created_at) VALUES ($1, $1, $1, 'owner-1', now())`,
        [id],
    );
}

beforeEach(async () => {
    await harness.reset();
    await seedOrg('org-grp');
    await seedOrg('org-hosted');
});
afterAll(() => harness.close());

describe('org_prompts remote-post fields (0033)', () => {
    it('stores and returns group metadata alongside hosted prompts cleanly', async () => {
        await recordOrgPrompt({
            orgId: 'org-grp',
            postId: 'p-remote',
            authorUid: 'u-recorder',
            groupDid: 'did:plc:grp1',
            remoteUri: 'at://did:plc:grp1/dev.antiphony.audio.post/p-remote',
            remoteCid: 'bafyp-remote',
        });
        await recordOrgPrompt({
            orgId: 'org-hosted',
            postId: 'p-hosted',
            authorUid: 'u-creator',
        });

        expect(await getOrgPromptOwnership('p-remote')).toEqual({
            orgId: 'org-grp',
            authorUid: 'u-recorder',
            groupDid: 'did:plc:grp1',
            remoteUri: 'at://did:plc:grp1/dev.antiphony.audio.post/p-remote',
            remoteCid: 'bafyp-remote',
        });
        expect(await getOrgPromptOwnership('p-hosted')).toEqual({
            orgId: 'org-hosted',
            authorUid: 'u-creator',
        });

        const spaceUri = 'at:space/did:plc:grp1/audio.voxpop.space.replies/p-remote';
        await setOrgPromptReplySpaceUri('p-remote', spaceUri);
        expect((await getOrgPromptOwnership('p-remote'))?.replySpaceUri).toBe(spaceUri);

        const page = await listOrgPrompts('org-grp', 10);
        expect(page.items).toHaveLength(1);
        expect(page.items[0]).toMatchObject({
            postId: 'p-remote',
            authorUid: 'u-recorder',
            groupDid: 'did:plc:grp1',
            remoteUri: 'at://did:plc:grp1/dev.antiphony.audio.post/p-remote',
            remoteCid: 'bafyp-remote',
            replySpaceUri: spaceUri,
        });
    });

    it('rejects duplicate remote_uri across prompts', async () => {
        await recordOrgPrompt({
            orgId: 'org-grp',
            postId: 'p1',
            authorUid: 'u-1',
            groupDid: 'did:plc:grp1',
            remoteUri: 'at://did:plc:grp1/dev.antiphony.audio.post/same',
            remoteCid: 'bafy1',
        });

        await expect(
            recordOrgPrompt({
                orgId: 'org-grp',
                postId: 'p2',
                authorUid: 'u-1',
                groupDid: 'did:plc:grp1',
                remoteUri: 'at://did:plc:grp1/dev.antiphony.audio.post/same',
                remoteCid: 'bafy2',
            }),
        ).rejects.toThrow();
    });
});

describe('org_remote_replies (0033)', () => {
    const spaceUri = 'at:space/did:plc:grp1/audio.voxpop.space.replies/p1';

    it('records, fetches by postId/URIs/author, and deletes remote reply attribution', async () => {
        await recordOrgRemoteReply({
            postId: 'r1',
            orgId: 'org-grp',
            promptPostId: 'p1',
            groupDid: 'did:plc:grp1',
            spaceUri,
            remoteUri: `${spaceUri}/did:plc:grp1/dev.antiphony.audio.post/r1`,
            remoteCid: 'bafyr1',
            authorUid: 'u-listener',
            authorDid: 'did:plc:listener',
        });

        const byId = await getOrgRemoteReply('r1');
        expect(byId).toMatchObject({
            postId: 'r1',
            orgId: 'org-grp',
            promptPostId: 'p1',
            authorUid: 'u-listener',
            authorDid: 'did:plc:listener',
        });

        const byUris = await getOrgRemoteRepliesByUris([`${spaceUri}/did:plc:grp1/dev.antiphony.audio.post/r1`]);
        expect(byUris.get(`${spaceUri}/did:plc:grp1/dev.antiphony.audio.post/r1`)?.authorUid).toBe('u-listener');

        const byAuthor = await listOrgRemoteRepliesByAuthor('u-listener');
        expect(byAuthor).toHaveLength(1);
        expect(byAuthor[0].postId).toBe('r1');

        expect((await listOrgRemoteReplies('org-grp')).map((r) => r.postId)).toEqual(['r1']);
        expect(await listOrgRemoteReplies('org-hosted')).toEqual([]);

        await deleteOrgRemoteReply('r1');
        expect(await getOrgRemoteReply('r1')).toBeNull();
    });
});

describe('org_group_write_queue (0033, 0035)', () => {
    const queueReply = (id: string, authorUid = 'u-listener') =>
        enqueueOrgGroupWrite({
            id,
            orgId: 'org-grp',
            promptPostId: 'p1',
            kind: 'reply',
            payload: { authorUid, text: id },
        });
    const queueRemoval = (id: string) =>
        enqueueOrgGroupWrite({ id, orgId: 'org-grp', promptPostId: 'p1', kind: 'delete_reply', payload: {} });

    it('lists the least-tried rows first, then the oldest, and finishes them', async () => {
        await queueReply('q1');
        await queueReply('q2');
        await queueReply('q3');
        expect(await countOrgGroupWrites('org-grp')).toBe(3);
        expect((await listOrgGroupWrites('org-grp', 10)).map((w) => w.id)).toEqual(['q1', 'q2', 'q3']);

        await markOrgGroupWriteAttempt('q1', 'host down');
        expect((await listOrgGroupWrites('org-grp', 10)).map((w) => w.id)).toEqual(['q2', 'q3', 'q1']);
        expect(await getOrgGroupWrite('q1')).toMatchObject({ attempts: 1, lastError: 'host down' });

        expect(await finishOrgGroupWrite('q1', 'reply')).toBe(true);
        expect(await getOrgGroupWrite('q1')).toBeNull();
    });

    it('lets one run hold a row, until it lets go or its lease runs out', async () => {
        await queueReply('q1');

        expect(await claimOrgGroupWrite('q1')).toMatchObject({ id: 'q1' });
        expect(await claimOrgGroupWrite('q1')).toBeNull();
        expect(await listOrgGroupWrites('org-grp')).toEqual([]);

        await markOrgGroupWriteAttempt('q1', 'host down');
        expect(await claimOrgGroupWrite('q1')).not.toBeNull();
        await harness.db.query(`UPDATE org_group_write_queue SET locked_until = now() - interval '1 second'`);
        expect(await claimOrgGroupWrite('q1')).not.toBeNull();
    });

    it('turns a queued reply into its removal, and never the other way round', async () => {
        await queueReply('q1');
        await claimOrgGroupWrite('q1');

        await queueRemoval('q1');
        expect(await getOrgGroupWrite('q1')).toMatchObject({ kind: 'delete_reply', payload: {} });
        // The run that was writing the reply learns it was replaced.
        expect(await finishOrgGroupWrite('q1', 'reply')).toBe(false);

        await queueReply('q1');
        expect(await getOrgGroupWrite('q1')).toMatchObject({ kind: 'delete_reply' });
    });

    it("finds one person's queued replies", async () => {
        await queueReply('q1');
        await queueReply('q2', 'u-other');
        await queueRemoval('q3');

        expect((await listQueuedOrgRepliesByAuthor('u-listener')).map((w) => w.id)).toEqual(['q1']);
    });

    it('lists only orgs whose group session works', async () => {
        await queueReply('q1');
        expect(await listOrgIdsWithGroupWrites()).toEqual([]);

        await upsertOrgGroup({
            orgId: 'org-grp',
            groupDid: 'did:plc:grp1',
            groupHostUrl: 'https://groups.example',
            authorizedByUserId: 'owner-1',
        });
        expect(await listOrgIdsWithGroupWrites()).toEqual(['org-grp']);

        await updateOrgGroupSessionStatus('org-grp', 'needs_reauth');
        expect(await listOrgIdsWithGroupWrites()).toEqual([]);
    });
});
