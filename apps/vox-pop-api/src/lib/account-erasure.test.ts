import { describe, it, expect, vi, beforeEach } from 'vitest';
import { antiphonyError, antiphonyOk } from '../testing/factories.js';

/**
 * The erasure job's control flow: paging Antiphony until `complete`, retrying,
 * cleaning app state per page, the reply spaces, and an audit record with no
 * personal data. The SQL itself is `erasure-store.test.ts`'s.
 */

vi.mock('./antiphony-client.js', () => ({ callAntiphonyJson: vi.fn() }));
vi.mock('./account-deactivation.js', () => ({ listOwnedPromptIds: vi.fn() }));
vi.mock('./reply-space.js', () => ({ deleteReplySpace: vi.fn() }));
vi.mock('./ports/bindings.js', () => ({
    avatarStore: { deleteByPrefix: vi.fn() },
    deletePostAppState: vi.fn(async () => undefined),
    detachKeptReplies: vi.fn(async () => undefined),
    deleteUserRows: vi.fn(async () => ({ users: 1 })),
    readErasureSubject: vi.fn(async () => ({ did: 'did:plc:erased' })),
    beginAdminAudit: vi.fn(async () => '42'),
    completeAdminAudit: vi.fn(async () => undefined),
}));

const { eraseAccount, ErasureIncompleteError } = await import('./account-erasure.js');
const { callAntiphonyJson } = await import('./antiphony-client.js');
const { listOwnedPromptIds } = await import('./account-deactivation.js');
const { deleteReplySpace } = await import('./reply-space.js');
const bindings = await import('./ports/bindings.js');
const { avatarStore } = bindings;
const store = bindings;
const audit = bindings;

const UID = 'erased-uid';
const uri = (id: string) => `at://did:web:voxpop.audio/dev.antiphony.audio.post/${id}`;
const page = (complete: boolean, deleted: [string, 'prompt' | 'reply'][], kept: string[] = []) =>
    antiphonyOk({
        complete,
        deleted: deleted.map(([postId, kind]) => ({ postId, uri: uri(postId), kind })),
        kept: kept.map((postId) => ({ postId, uri: uri(postId) })),
    });

const run = () =>
    eraseAccount({ uid: UID, operatorDid: 'did:plc:operator', requestId: 'req-1', sleep: async () => undefined });

beforeEach(() => {
    vi.mocked(listOwnedPromptIds).mockResolvedValue({ ok: true, ids: ['p1', 'p2'] });
    vi.mocked(deleteReplySpace).mockImplementation(async (_c, rkey) => ({
        ok: true,
        outcome: rkey === 'p1' ? 'not-empty' : 'deleted',
    }));
    vi.mocked(avatarStore.deleteByPrefix).mockResolvedValue(2);
});

describe('eraseAccount', () => {
    it('loops the erase until complete, cleaning each page, then spaces, avatars and rows', async () => {
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce(page(false, [['r-a', 'reply'], ['p1', 'prompt']], ['r-kept']))
            .mockResolvedValueOnce(page(true, [['p2', 'prompt']]));

        const report = await run();

        expect(callAntiphonyJson).toHaveBeenCalledTimes(2);
        expect(callAntiphonyJson).toHaveBeenCalledWith(null, 'POST', `/api/v1/authors/${UID}/erase`, {
            body: { replies: 'keep-with-did', limit: 100 },
        });
        expect(store.deletePostAppState).toHaveBeenNthCalledWith(1, ['r-a', 'p1']);
        expect(store.detachKeptReplies).toHaveBeenNthCalledWith(1, ['r-kept']);
        // The pre-listed prompts are cleaned too, covering a lost page.
        expect(store.deletePostAppState).toHaveBeenLastCalledWith(['p1', 'p2']);
        expect(deleteReplySpace).toHaveBeenCalledTimes(2);
        expect(avatarStore.deleteByPrefix).toHaveBeenCalledWith(`avatars/${UID}_`);
        expect(store.deleteUserRows).toHaveBeenCalledWith(UID, 'did:plc:erased');
        expect(report).toMatchObject({
            auditId: '42',
            deletedPosts: 3,
            deletedPrompts: 2,
            keptReplies: 1,
            spaces: { deleted: 1, absent: 0, keptNonEmpty: 1 },
            avatarsDeleted: 2,
        });
    });

    it('deletes the Antiphony posts before any user row, so a failed run can be found and re-run', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(antiphonyError(400));

        await expect(run()).rejects.toBeInstanceOf(ErasureIncompleteError);
        expect(store.deleteUserRows).not.toHaveBeenCalled();
        expect(audit.completeAdminAudit).not.toHaveBeenCalled();
    });

    it('retries a transient failure and carries on', async () => {
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce(antiphonyError(502))
            .mockResolvedValueOnce(antiphonyError(429))
            .mockResolvedValueOnce(page(true, [['p1', 'prompt']]));

        await run();

        expect(callAntiphonyJson).toHaveBeenCalledTimes(3);
        expect(store.deleteUserRows).toHaveBeenCalled();
    });

    it('gives up after the attempt budget with an error that names the audit row', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(antiphonyError(503));

        const err = await run().catch((e: unknown) => e);

        expect(err).toBeInstanceOf(ErasureIncompleteError);
        expect((err as InstanceType<typeof ErasureIncompleteError>).auditId).toBe('42');
        expect(callAntiphonyJson).toHaveBeenCalledTimes(5);
    });

    it('treats a malformed page as a failure, never as completion', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(antiphonyOk({ complete: 'yes' }));

        await expect(run()).rejects.toBeInstanceOf(ErasureIncompleteError);
        expect(store.deleteUserRows).not.toHaveBeenCalled();
    });

    it('writes an audit record with URIs and counts, and no personal data', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(page(true, [['p1', 'prompt']]));

        await run();

        expect(audit.beginAdminAudit).toHaveBeenCalledWith(
            expect.objectContaining({ actorDid: 'did:plc:operator', action: 'account.erase', targetType: 'user', targetId: UID }),
        );
        const [, result] = vi.mocked(audit.completeAdminAudit).mock.calls[0]!;
        expect(result).toMatchObject({ complete: true, deletedUris: [uri('p1')] });
        // The subject's DID was read to clean up their OAuth session; it must
        // not land in the record.
        expect(JSON.stringify(result)).not.toContain('did:plc:erased');
    });
});
