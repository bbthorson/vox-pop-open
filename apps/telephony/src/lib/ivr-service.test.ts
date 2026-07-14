import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * IVR tests (Stream 4 F7 C) — the voicemail → reply-post path.
 *
 * The write is now four chained hops against the BFF (identity → recording
 * bytes → Antiphony blob → reply post), so the things worth pinning down are
 * the ones that would silently misattribute or duplicate someone's message:
 * that the reply hangs off the RIGHT prompt, is authored by the phone-derived
 * uid, and carries `RecordingSid` as its idempotency key.
 */

vi.mock('./api-client.js', async (orig) => ({
    ...(await orig<typeof import('./api-client.js')>()),
    apiRequest: vi.fn(),
}));
vi.mock('./twilio-recording.js', async (orig) => ({
    ...(await orig<typeof import('./twilio-recording.js')>()),
    fetchTwilioRecording: vi.fn(),
}));
vi.mock('./forwarding.js', () => ({
    findUserByForwardedPhone: vi.fn(),
    findUserByDedicatedNumber: vi.fn(),
}));
vi.mock('./sms.js', () => ({ sendCallerInviteSms: vi.fn().mockResolvedValue(undefined) }));

process.env.LOG_LEVEL = 'silent';

const { IvrService } = await import('./ivr-service.js');
const { apiRequest } = await import('./api-client.js');
const { fetchTwilioRecording } = await import('./twilio-recording.js');
const { sendCallerInviteSms } = await import('./sms.js');

const ivr = new IvrService();

const BLOB = { $type: 'blob', ref: { $link: 'bafyCID' }, mimeType: 'audio/mpeg', size: 3 };

const DEFAULT_TARGET = { postId: 'post_default', title: 'Ask me anything', audioUrl: 'https://cdn/greeting.mp3' };
const EXT_TARGET = { postId: 'post_ext', title: 'Best concert ever', extension: '101' };

/** Route the mocked `apiRequest` by path, so each test only states what it cares about. */
function routeApi(overrides: Record<string, unknown> = {}) {
    vi.mocked(apiRequest).mockImplementation(async (path: string) => {
        for (const [prefix, value] of Object.entries(overrides)) {
            if (path.startsWith(prefix)) return value;
        }
        if (path.startsWith('/api/v1/system/voicemail/routing')) {
            return { success: true, data: { default: DEFAULT_TARGET, options: [EXT_TARGET] } };
        }
        if (path.startsWith('/api/v1/system/users/by-phone')) {
            return { success: true, data: { uid: 'uid_from_phone' } };
        }
        if (path.startsWith('/api/v1/system/audio/upload')) {
            return { success: true, data: { blob: BLOB } };
        }
        if (path.startsWith('/api/v1/system/replies')) {
            return { success: true, data: { postId: 'post_reply' } };
        }
        if (path.startsWith('/api/v1/system/users/')) {
            return { success: true, data: { id: 'owner', handle: 'alice', displayName: 'Alice' } };
        }
        if (path.startsWith('/api/v1/users/')) {
            return { success: true, data: { id: 'owner', handle: 'alice' } };
        }
        throw new Error(`unexpected path: ${path}`);
    });
}

/** The single `apiRequest` call whose path starts with `prefix`. */
function callTo(prefix: string) {
    const call = vi.mocked(apiRequest).mock.calls.find(([p]) => p.startsWith(prefix));
    if (!call) throw new Error(`no call to ${prefix}`);
    return { path: call[0], options: call[1] };
}

beforeEach(() => {
    vi.clearAllMocks();
    routeApi();
    vi.mocked(fetchTwilioRecording).mockResolvedValue(
        new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' }),
    );
});

describe('handleIncomingCall', () => {
    it("plays the owner's default prompt and records against its post id", async () => {
        const actions = await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });

        const gather = actions.find((a) => a.type === 'gather');
        expect(gather).toBeDefined();
        // `#`-terminated, not fixed-length: an extension may be 1 digit or 6.
        expect(gather).toMatchObject({ finishOnKey: '#' });
        expect(gather?.type === 'gather' && gather.actions).toContainEqual({
            type: 'play',
            url: DEFAULT_TARGET.audioUrl,
        });

        const record = actions.find((a) => a.type === 'record');
        expect(record?.type === 'record' && record.actionUrl).toContain(`promptPostId=${DEFAULT_TARGET.postId}`);
    });

    it('announces each extension digit by digit (TTS would say "one hundred and one")', async () => {
        const actions = await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });
        const gather = actions.find((a) => a.type === 'gather');
        const said = gather?.type === 'gather' ? gather.actions.map((a) => (a.type === 'say' ? a.text : '')) : [];

        expect(said.join(' ')).toContain('dial extension 1 0 1');
    });

    it('hangs up when the user has no prompt for a voicemail to answer', async () => {
        routeApi({
            '/api/v1/system/voicemail/routing': { success: true, data: { default: null, options: [] } },
        });

        const actions = await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });

        expect(actions).toContainEqual({ type: 'say', text: 'The user has not set up a voicemail.' });
        expect(actions.some((a) => a.type === 'record')).toBe(false);
    });
});

describe('handleDigitInput', () => {
    it('records against the prompt behind the dialed extension', async () => {
        const actions = await ivr.handleDigitInput({ userId: 'owner', digits: '101' });

        const record = actions.find((a) => a.type === 'record');
        expect(record?.type === 'record' && record.actionUrl).toContain(`promptPostId=${EXT_TARGET.postId}`);
    });

    it('falls back to the default prompt on an unknown extension rather than dropping the caller', async () => {
        const actions = await ivr.handleDigitInput({ userId: 'owner', digits: '999' });

        const record = actions.find((a) => a.type === 'record');
        expect(record?.type === 'record' && record.actionUrl).toContain(`promptPostId=${DEFAULT_TARGET.postId}`);
    });
});

describe('handleRecordingComplete', () => {
    const ctx = {
        promptPostId: 'post_ext',
        promptOwnerUid: 'owner',
        recordingUrl: 'https://api.twilio.com/rec/RE1',
        recordingSid: 'RE1',
        callerAddress: '+15551234567',
        callerPhoneNumber: '+15551234567',
    };

    it("writes the voicemail as a reply post authored by the caller's phone-derived uid", async () => {
        const actions = await ivr.handleRecordingComplete(ctx);

        expect(callTo('/api/v1/system/users/by-phone').options).toMatchObject({
            body: { phoneNumber: '+15551234567' },
        });

        const reply = callTo('/api/v1/system/replies');
        expect(reply.options).toMatchObject({
            body: {
                authorUid: 'uid_from_phone',
                parentPostId: 'post_ext',
                embed: { $type: 'dev.antiphony.embed.audio', audio: BLOB },
            },
        });

        expect(actions).toContainEqual({ type: 'hangup' });
    });

    it('uploads the recording bytes with the caller as the acting author', async () => {
        await ivr.handleRecordingComplete(ctx);

        const upload = callTo('/api/v1/system/audio/upload');
        const form = (upload.options as { formData: FormData }).formData;
        expect(form.get('authorUid')).toBe('uid_from_phone');
        expect(form.get('file')).toBeInstanceOf(Blob);
    });

    it('keys both writes on RecordingSid, so a retried Twilio webhook cannot duplicate the message', async () => {
        await ivr.handleRecordingComplete(ctx);

        expect(callTo('/api/v1/system/audio/upload').options).toMatchObject({ idempotencyKey: 'RE1' });
        expect(callTo('/api/v1/system/replies').options).toMatchObject({ idempotencyKey: 'RE1' });
    });

    it('falls back to the anonymous author when the caller withholds their number', async () => {
        await ivr.handleRecordingComplete({ ...ctx, callerPhoneNumber: undefined, callerAddress: '' });

        expect(
            vi.mocked(apiRequest).mock.calls.some(([p]) => p.startsWith('/api/v1/system/users/by-phone')),
        ).toBe(false);
        expect(callTo('/api/v1/system/replies').options).toMatchObject({
            body: { authorUid: 'guest_sip' },
        });
    });

    it('still saves the voicemail when identity resolution fails — an unattributed message beats a lost one', async () => {
        routeApi({ '/api/v1/system/users/by-phone': Promise.reject(new Error('firebase down')) });

        await ivr.handleRecordingComplete(ctx);

        expect(callTo('/api/v1/system/replies').options).toMatchObject({
            body: { authorUid: 'guest_sip' },
        });
    });

    it('does not write a reply when the recording could not be fetched', async () => {
        vi.mocked(fetchTwilioRecording).mockRejectedValue(new Error('404 forever'));

        const actions = await ivr.handleRecordingComplete(ctx);

        expect(
            vi.mocked(apiRequest).mock.calls.some(([p]) => p.startsWith('/api/v1/system/replies')),
        ).toBe(false);
        expect(actions).toContainEqual({
            type: 'say',
            text: 'An error occurred while saving your message.',
        });
    });

    it('rejects a recording with no prompt to attach to', async () => {
        const actions = await ivr.handleRecordingComplete({ ...ctx, promptPostId: '' });

        expect(actions).toContainEqual({ type: 'say', text: 'Error saving recording.' });
        expect(vi.mocked(apiRequest)).not.toHaveBeenCalled();
    });

    it('SMS-invites a caller who is not already a Vox Pop user', async () => {
        await ivr.handleRecordingComplete(ctx);
        expect(sendCallerInviteSms).toHaveBeenCalledWith('+15551234567', 'Alice');
    });
});
