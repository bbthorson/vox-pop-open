import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PendingUploadRecord } from './ports/pending-uploads.js';

/**
 * Unit tests for the pending-upload holding area (F7 D pt.2), focused on
 * `resolvePendingUpload`'s fail-closed guards — the ones that decide whether
 * staged audio may be bound to a reply at all.
 *
 * ## Both halves are mocked at their adapter, not at a storage SDK
 *
 * There are two separate jobs: mapping a stored row to a `PendingUploadRecord`,
 * and deciding whether that record may be bound. The first is the adapter's and
 * has its own PGlite-backed suite; the second is this module's and is the only
 * thing here. Asserting on stored row shapes here would conflate the two.
 *
 * The row and the bytes live in different places now — Postgres and R2 — which
 * is why there are two mocks rather than one.
 */

const rows = new Map<string, PendingUploadRecord>();
const deleteRowSpy = vi.fn(async (id: string) => {
    rows.delete(id);
});
const deleteObjectSpy = vi.fn(async () => undefined);

vi.mock('../adapters/outbound/postgres/pending-upload-store.js', () => ({
    postgresPendingUploadStore: {
        put: vi.fn(async (record: PendingUploadRecord) => {
            rows.set(record.id, record);
        }),
        get: vi.fn(async (id: string) => rows.get(id) ?? null),
        delete: deleteRowSpy,
    },
}));

const readObjectSpy = vi.fn(async () => new Uint8Array([1, 2, 3]));

vi.mock('../adapters/outbound/r2/staged-audio-store.js', () => ({
    r2StagedAudioStore: { save: vi.fn(), read: readObjectSpy, delete: deleteObjectSpy },
}));

vi.mock('./antiphony-client.js', () => ({ uploadBlobToAntiphony: vi.fn() }));
vi.mock('./reply-space.js', () => {
    const replySpaceForParent = vi.fn();
    return {
        replySpaceForParent,
        resolveReplyUploadTarget: async (...args: unknown[]) => {
            const space = await replySpaceForParent(...args);
            return space ? { kind: 'hosted', space } : null;
        },
    };
});

// `bindings.ts` picks the staged-audio store at import: R2 when configured, an
// in-memory map otherwise. These make it pick R2 — which the mock above stands
// in for — so this suite exercises the binding the deployed service uses rather
// than the dev fallback.
process.env.R2_ACCOUNT_ID = 'test-account';
process.env.R2_ACCESS_KEY_ID = 'test-key';
process.env.R2_SECRET_ACCESS_KEY = 'test-secret';

const { createPendingUpload, resolvePendingUpload, consumePendingUpload, resolvePendingEmbed } = await import(
    './pending-uploads.js'
);
const { r2StagedAudioStore } = await import('../adapters/outbound/r2/staged-audio-store.js');
const { uploadBlobToAntiphony } = await import('./antiphony-client.js');
const { replySpaceForParent } = await import('./reply-space.js');

const inTenMinutes = () => new Date(Date.now() + 10 * 60 * 1000);

/** A well-formed record, scoped to `post-1`. */
const stagedRecord = (overrides: Partial<PendingUploadRecord> = {}): PendingUploadRecord => ({
    id: 'pend_abc',
    storagePath: 'pending/pend_abc.webm',
    mimeType: 'audio/webm',
    sizeBytes: 4096,
    parentPostId: 'post-1',
    ipHash: 'iphash',
    expiresAt: inTenMinutes(),
    ...overrides,
});

beforeEach(() => {
    rows.clear();
});

describe('resolvePendingUpload', () => {
    it('resolves a live, correctly-scoped row', async () => {
        rows.set('pend_abc', stagedRecord());

        const got = await resolvePendingUpload('pend_abc', 'post-1');

        expect(got).toMatchObject({ id: 'pend_abc', storagePath: 'pending/pend_abc.webm' });
    });

    it('returns null for a row scoped to a different post (rebinding attempt)', async () => {
        rows.set('pend_abc', stagedRecord({ parentPostId: 'someone-elses-post' }));

        await expect(resolvePendingUpload('pend_abc', 'post-1')).resolves.toBeNull();
    });

    it('returns null once the TTL has lapsed', async () => {
        // The caller enforces expiry, per the port's contract — a store is
        // allowed to expire early but never late, so this check cannot move.
        rows.set('pend_abc', stagedRecord({ expiresAt: new Date(Date.now() - 1000) }));

        await expect(resolvePendingUpload('pend_abc', 'post-1')).resolves.toBeNull();
    });

    it('returns null for an unknown id', async () => {
        await expect(resolvePendingUpload('nope', 'post-1')).resolves.toBeNull();
    });

    it('returns null when the store fails closed on a row it cannot map', async () => {
        // The store answers `null` for a row whose shape it does not recognise
        // or whose expiry it cannot recover — inventing an expiry is the one
        // mistake the port's contract names outright. Previously this suite
        // tested that mapping directly, against a legacy core-api document;
        // the mapping now belongs to the adapter, and what is left to assert
        // here is that a `null` is treated as absent rather than as an error.
        rows.clear();

        await expect(resolvePendingUpload('pend_unmappable', 'post-1')).resolves.toBeNull();
    });
});

describe('consumePendingUpload', () => {
    it('drops BOTH the row and the staged object (Antiphony now holds the bytes)', async () => {
        await consumePendingUpload('pend_abc', 'pending/pend_abc.webm');

        expect(deleteRowSpy).toHaveBeenCalledOnce();
        expect(deleteObjectSpy).toHaveBeenCalledOnce();
    });

    it('swallows cleanup failures — the reply already succeeded', async () => {
        deleteObjectSpy.mockRejectedValueOnce(new Error('bucket down'));

        await expect(
            consumePendingUpload('pend_abc', 'pending/pend_abc.webm'),
        ).resolves.toBeUndefined();
    });
});

describe('resolvePendingEmbed', () => {
    const ctx = { get: () => 'req-1' } as unknown as import('hono').Context;
    const BLOB = { $type: 'blob' as const, ref: { $link: 'bafkreistaged' }, mimeType: 'audio/webm', size: 3 };

    it("uploads the staged bytes into the prompt's reply space, as the now-authenticated replier", async () => {
        rows.set('pend_abc', stagedRecord());
        const space = { type: 'audio.voxpop.space.replies', skey: 'post-1' };
        vi.mocked(replySpaceForParent).mockResolvedValue(space);
        vi.mocked(uploadBlobToAntiphony).mockResolvedValue({ ok: true, status: 200, data: { blob: BLOB, space } });

        const bound = await resolvePendingEmbed(ctx, {
            pendingUploadId: 'pend_abc',
            parentPostId: 'post-1',
            actingActor: 'u-replier',
        });

        expect(bound).toMatchObject({ ok: true, embed: { audio: BLOB } });
        expect(replySpaceForParent).toHaveBeenCalledWith(ctx, 'post-1', 'u-replier');
        expect(uploadBlobToAntiphony).toHaveBeenCalledWith(
            ctx,
            expect.objectContaining({ actingActor: 'u-replier', space }),
        );
    });

    it('fails closed with 502 when the reply space cannot be had, and uploads nothing', async () => {
        rows.set('pend_abc', stagedRecord());
        vi.mocked(replySpaceForParent).mockResolvedValue(null);

        const bound = await resolvePendingEmbed(ctx, {
            pendingUploadId: 'pend_abc',
            parentPostId: 'post-1',
            actingActor: 'u-replier',
        });

        expect(bound).toMatchObject({ ok: false, status: 502 });
        expect(uploadBlobToAntiphony).not.toHaveBeenCalled();
        expect(rows.has('pend_abc')).toBe(true);
    });

    // The anonymous half of this flow staged bytes under a post id; binding is
    // where that scope is enforced. Uploading first and checking after would
    // put a stranger's recording into Antiphony under the wrong thread.
    it('404s a staged upload scoped to a different post, and uploads nothing', async () => {
        rows.set('pend_abc', stagedRecord({ parentPostId: 'post-1' }));

        const bound = await resolvePendingEmbed(ctx, {
            pendingUploadId: 'pend_abc',
            parentPostId: 'post-OTHER',
            actingActor: 'u-replier',
        });

        expect(bound).toMatchObject({ ok: false, status: 404 });
        expect(readObjectSpy).not.toHaveBeenCalled();
        expect(uploadBlobToAntiphony).not.toHaveBeenCalled();
    });

    it('502s when the staged bytes cannot be read, and uploads nothing', async () => {
        rows.set('pend_abc', stagedRecord());
        readObjectSpy.mockRejectedValueOnce(new Error('R2 unavailable'));

        const bound = await resolvePendingEmbed(ctx, {
            pendingUploadId: 'pend_abc',
            parentPostId: 'post-1',
            actingActor: 'u-replier',
        });

        expect(bound).toMatchObject({ ok: false, status: 502 });
        expect(uploadBlobToAntiphony).not.toHaveBeenCalled();
    });

    it('502s when Antiphony rejects the bytes, and leaves the row for a retry', async () => {
        rows.set('pend_abc', stagedRecord());
        const space = { type: 'audio.voxpop.space.replies', skey: 'post-1' };
        vi.mocked(replySpaceForParent).mockResolvedValue(space);
        vi.mocked(uploadBlobToAntiphony).mockResolvedValue({ ok: false, status: 413 });

        const bound = await resolvePendingEmbed(ctx, {
            pendingUploadId: 'pend_abc',
            parentPostId: 'post-1',
            actingActor: 'u-replier',
        });

        expect(bound).toMatchObject({ ok: false, status: 502 });
        expect(rows.has('pend_abc')).toBe(true);
        expect(deleteRowSpy).not.toHaveBeenCalled();
    });
});

describe('createPendingUpload', () => {
    it('stages the bytes, then records a row scoped to the post that resolves', async () => {
        const bytes = new Uint8Array([1, 2, 3, 4]);

        const { pendingId } = await createPendingUpload({
            bytes,
            mimeType: 'audio/webm',
            parentPostId: 'post-1',
            ipHash: 'iphash',
        });

        expect(pendingId).toMatch(/^pend_/);
        const storagePath = `pending/${pendingId}.webm`;
        expect(r2StagedAudioStore.save).toHaveBeenCalledWith(storagePath, bytes, 'audio/webm');
        expect(rows.get(pendingId)).toMatchObject({ storagePath, sizeBytes: 4, parentPostId: 'post-1' });

        expect(await resolvePendingUpload(pendingId, 'post-1')).not.toBeNull();
        expect(await resolvePendingUpload(pendingId, 'post-2')).toBeNull();
    });

    it('writes no row when staging the bytes fails', async () => {
        // Bytes first, by design: a row pointing at bytes that never landed
        // would resolve, then 502 at bind time.
        vi.mocked(r2StagedAudioStore.save).mockRejectedValueOnce(new Error('R2 unavailable'));

        await expect(
            createPendingUpload({ bytes: new Uint8Array([1]), mimeType: 'audio/webm', parentPostId: 'post-1', ipHash: 'h' }),
        ).rejects.toThrow('R2 unavailable');
        expect(rows.size).toBe(0);
    });
});
