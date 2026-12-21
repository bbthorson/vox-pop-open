import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { ANONYMOUS_REPLIER_UID } from 'shared/types/records';
import { requestId } from '../../../middleware/request-id.js';

const verifyInboundWebhook = vi.fn();
const getAccountBlock = vi.fn();
const getVoicemailRouting = vi.fn();
const findOrCreateAuthUserByPhone = vi.fn();
const getAntiphonyPost = vi.fn();
const listAntiphonyPosts = vi.fn();
const uploadBlobToAntiphony = vi.fn();
const replySpaceForParent = vi.fn();
const createReplyOrchestrated = vi.fn();

vi.mock('../../../middleware/rate-limit.js', async (orig) => {
    const actual = await orig<typeof import('../../../middleware/rate-limit.js')>();
    return {
        ...actual,
        rateLimit: () => async (_c: unknown, next: () => Promise<void>) => next(),
    };
});

vi.mock('../../../lib/ports/bindings.js', () => ({
    verifyInboundWebhook,
    getAccountBlock,
    getVoicemailRouting,
    findOrCreateAuthUserByPhone,
    getOrgPromptOwnership: vi.fn(async () => null),
    getOrgRemoteReply: vi.fn(async () => null),
}));

vi.mock('../../../lib/antiphony-client.js', () => ({
    getAntiphonyPost,
    listAntiphonyPosts,
    uploadBlobToAntiphony,
}));

vi.mock('../../../lib/reply-space.js', () => ({
    replySpaceForParent,
    resolveReplyUploadTarget: async () => {
        const space = await replySpaceForParent();
        return space ? { kind: 'hosted', space } : null;
    },
}));

vi.mock('../../../lib/reply-creation.js', () => ({
    createReplyOrchestrated,
}));

vi.mock('../../../lib/idempotency.js', () => ({
    checkIdempotency: vi.fn(async () => null),
    saveIdempotencyResult: vi.fn(async () => undefined),
    failIdempotency: vi.fn(async () => undefined),
    IdempotencyInProgressError: class extends Error {},
}));

const { ingestWebhookRoute } = await import('./ingest-webhook.js');

function buildApp() {
    const app = new Hono();
    app.use('*', requestId());
    app.route('/api/v1/ingest', ingestWebhookRoute);
    return app;
}

const VALID_MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);

function makeAudioForm(fields: Record<string, string> = {}) {
    const form = new FormData();
    form.set('file', new File([VALID_MP3], 'voicemail.mp3', { type: 'audio/mpeg' }));
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return form;
}

describe('POST /api/v1/ingest/:id', () => {
    beforeEach(() => {
        verifyInboundWebhook.mockResolvedValue({ id: 'wh-1', uid: 'owner-1', promptId: 'prompt-1' });
        getAccountBlock.mockResolvedValue(null);
        getVoicemailRouting.mockResolvedValue({ defaultPromptId: null, extensions: {} });
        findOrCreateAuthUserByPhone.mockResolvedValue({ uid: 'caller-u1', created: false });
        getAntiphonyPost.mockResolvedValue({
            ok: true,
            status: 200,
            data: {
                uri: 'at://did:plc:owner/dev.antiphony.audio.post/prompt-1',
                cid: 'bafyprompt1',
                kind: 'prompt',
                viewer: { isAuthor: true },
                author: { id: 'owner-1' },
                record: { title: 'My Prompt', text: '' },
            },
        });
        replySpaceForParent.mockResolvedValue('at:space/did:plc:owner/audio.voxpop.space.replies/prompt-1');
        uploadBlobToAntiphony.mockResolvedValue({
            ok: true,
            status: 200,
            data: {
                blob: {
                    $type: 'blob',
                    ref: { $link: 'bafyblob1' },
                    mimeType: 'audio/mpeg',
                    size: VALID_MP3.byteLength,
                },
            },
        });
        createReplyOrchestrated.mockResolvedValue({
            ok: true,
            status: 201,
            data: { postId: 'reply-99' },
        });
    });

    it('rejects requests without a webhook token with 401', async () => {
        const res = await buildApp().request('/api/v1/ingest/wh-1', {
            method: 'POST',
            body: makeAudioForm(),
        });
        expect(res.status).toBe(401);
        expect(verifyInboundWebhook).not.toHaveBeenCalled();
    });

    it('rejects invalid or revoked tokens with 401', async () => {
        verifyInboundWebhook.mockResolvedValue(null);
        const res = await buildApp().request('/api/v1/ingest/wh-1', {
            method: 'POST',
            headers: { authorization: 'Bearer vpwh_bad' },
            body: makeAudioForm(),
        });
        expect(res.status).toBe(401);
    });

    it('accepts multipart audio with Bearer token and attributes the reply to ANONYMOUS_REPLIER_UID', async () => {
        const res = await buildApp().request('/api/v1/ingest/wh-1', {
            method: 'POST',
            headers: { authorization: 'Bearer vpwh_secret' },
            body: makeAudioForm({ text: 'Hey there', durationSec: '12' }),
        });

        expect(res.status).toBe(201);
        const body = (await res.json()) as { success: boolean; data: { replyId: string; promptId: string } };
        expect(body).toEqual({ success: true, data: { replyId: 'reply-99', promptId: 'prompt-1' } });
        expect(uploadBlobToAntiphony).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                actingActor: ANONYMOUS_REPLIER_UID,
                contentType: 'audio/mpeg',
                space: 'at:space/did:plc:owner/audio.voxpop.space.replies/prompt-1',
            }),
        );
        expect(createReplyOrchestrated).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                authorUid: ANONYMOUS_REPLIER_UID,
                parentPostId: 'prompt-1',
                text: 'Hey there',
                embed: expect.objectContaining({ duration: 12 }),
            }),
        );
    });

    it('accepts X-VoxPop-Webhook-Token header and ignores any spoofed callerPhone field', async () => {
        const res = await buildApp().request('/api/v1/ingest/wh-1', {
            method: 'POST',
            headers: { 'x-voxpop-webhook-token': 'vpwh_secret' },
            body: makeAudioForm({ callerPhone: '+14155551234' }),
        });

        expect(res.status).toBe(201);
        expect(findOrCreateAuthUserByPhone).not.toHaveBeenCalled();
        expect(createReplyOrchestrated).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ authorUid: ANONYMOUS_REPLIER_UID, parentPostId: 'prompt-1' }),
        );
    });

    it('falls back to the owner voicemail default prompt when webhook has no pinned promptId', async () => {
        verifyInboundWebhook.mockResolvedValue({ id: 'wh-1', uid: 'owner-1', promptId: null });
        getVoicemailRouting.mockResolvedValue({ defaultPromptId: 'prompt-default', extensions: {} });
        getAntiphonyPost.mockResolvedValue({
            ok: true,
            status: 200,
            data: {
                uri: 'at://did:plc:owner/dev.antiphony.audio.post/prompt-default',
                cid: 'bafydef',
                kind: 'prompt',
                viewer: { isAuthor: true },
                author: { id: 'owner-1' },
                record: { title: 'Default', text: '' },
            },
        });

        const res = await buildApp().request('/api/v1/ingest/wh-1', {
            method: 'POST',
            headers: { authorization: 'Bearer vpwh_secret' },
            body: makeAudioForm(),
        });

        expect(res.status).toBe(201);
        const body = (await res.json()) as { data: { promptId: string } };
        expect(body.data.promptId).toBe('prompt-default');
    });

    it('returns 400 on invalid durationSec', async () => {
        const res = await buildApp().request('/api/v1/ingest/wh-1', {
            method: 'POST',
            headers: { authorization: 'Bearer vpwh_secret' },
            body: makeAudioForm({ durationSec: '-5' }),
        });
        expect(res.status).toBe(400);
    });

    it('returns 403 when the webhook owner account is disabled', async () => {
        getAccountBlock.mockResolvedValue('disabled');
        const res = await buildApp().request('/api/v1/ingest/wh-1', {
            method: 'POST',
            headers: { authorization: 'Bearer vpwh_secret' },
            body: makeAudioForm(),
        });
        expect(res.status).toBe(403);
    });
});
