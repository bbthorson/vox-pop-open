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
vi.mock('./playable-audio.js', () => ({ isTwilioPlayable: vi.fn() }));

process.env.LOG_LEVEL = 'silent';

const { IvrService } = await import('./ivr-service.js');
const { apiRequest } = await import('./api-client.js');
const { fetchTwilioRecording } = await import('./twilio-recording.js');
const { sendCallerInviteSms } = await import('./sms.js');
const { isTwilioPlayable } = await import('./playable-audio.js');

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
    // Default to playable; the webm case is exercised explicitly below.
    vi.mocked(isTwilioPlayable).mockResolvedValue(true);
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

    it('plays the mp3 rendition when the source format is one Twilio cannot decode', async () => {
        process.env.TELEPHONY_AUDIO_FUNCTION_URL = 'https://fn.example/telephonyAudio';
        // Source is webm (unplayable); the rendition service answers with mp3.
        vi.mocked(isTwilioPlayable).mockImplementation(async (url: string) =>
            url.startsWith('https://fn.example/'),
        );

        try {
            const actions = await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });
            const gather = actions.find((a) => a.type === 'gather');
            const played = gather?.type === 'gather' ? gather.actions.find((a) => a.type === 'play') : undefined;

            expect(played?.type === 'play' && played.url).toBe(
                `https://fn.example/telephonyAudio?src=${encodeURIComponent(DEFAULT_TARGET.audioUrl)}`,
            );
        } finally {
            delete process.env.TELEPHONY_AUDIO_FUNCTION_URL;
        }
    });

    it('warms the rendition cache and speaks the title when it is not ready yet', async () => {
        process.env.TELEPHONY_AUDIO_FUNCTION_URL = 'https://fn.example/telephonyAudio';
        // Neither the source nor the (not-yet-built) rendition is playable.
        vi.mocked(isTwilioPlayable).mockResolvedValue(false);
        const warm = vi.fn().mockResolvedValue({ ok: true });
        vi.stubGlobal('fetch', warm);

        try {
            const actions = await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });
            const gather = actions.find((a) => a.type === 'gather');
            const children = gather?.type === 'gather' ? gather.actions : [];

            expect(children.some((a) => a.type === 'play')).toBe(false);
            expect(children).toContainEqual({ type: 'say', text: DEFAULT_TARGET.title });
            // A cold rendition must not block the call, but it should be built
            // in the background so the NEXT caller hears the real audio.
            expect(warm).toHaveBeenCalledWith(
                expect.stringContaining('https://fn.example/telephonyAudio'),
                expect.objectContaining({ method: 'HEAD' }),
            );
        } finally {
            delete process.env.TELEPHONY_AUDIO_FUNCTION_URL;
            vi.unstubAllGlobals();
        }
    });

    it('speaks the prompt title instead of playing audio Twilio cannot decode', async () => {
        // Browser-recorded prompts are webm/opus. `<Play>` does not reject
        // those — it emits static — so an unplayable format must never reach it.
        // No rendition service configured here, so the title is all we have.
        vi.mocked(isTwilioPlayable).mockResolvedValue(false);

        const actions = await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });
        const gather = actions.find((a) => a.type === 'gather');
        const children = gather?.type === 'gather' ? gather.actions : [];

        expect(children.some((a) => a.type === 'play')).toBe(false);
        expect(children).toContainEqual({ type: 'say', text: DEFAULT_TARGET.title });

        // The caller still gets recorded against the right prompt — degrading
        // the greeting must not cost the voicemail.
        const record = actions.find((a) => a.type === 'record');
        expect(record?.type === 'record' && record.actionUrl).toContain(
            `promptPostId=${DEFAULT_TARGET.postId}`,
        );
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

    it('bounds the extension window explicitly, because Twilio defaults it to 5s', async () => {
        const actions = await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });
        const gather = actions.find((a) => a.type === 'gather');

        // Omitting the attribute is what produced the reported dead pause
        // between the greeting and the record beep.
        expect(gather?.type === 'gather' && gather.timeout).toBe(3);
    });

    it('gives the rendition probe a budget that clears a Cloud Run cold start', async () => {
        process.env.TELEPHONY_AUDIO_FUNCTION_URL = 'https://fn.example/rendition';
        vi.mocked(isTwilioPlayable).mockImplementation(async (url: string) =>
            url.startsWith('https://fn.example/'),
        );

        try {
            await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });

            // The shared 2s default is right for the original (a GCS object that
            // answers immediately) and wrong for the rendition service, which
            // scales to zero. A measured cold start took 1.856s and lost to it.
            expect(isTwilioPlayable).toHaveBeenCalledWith(
                expect.stringContaining('https://fn.example/rendition'),
                { method: 'HEAD', timeoutMs: 5000 },
            );
        } finally {
            delete process.env.TELEPHONY_AUDIO_FUNCTION_URL;
        }
    });

    describe('when the owner has no extension prompts', () => {
        beforeEach(() => {
            routeApi({
                '/api/v1/system/voicemail/routing': {
                    success: true,
                    data: { default: DEFAULT_TARGET, options: [] },
                },
            });
        });

        it('skips the gather entirely and goes straight to recording', async () => {
            const actions = await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });

            // A gather with nothing to collect still burns its timeout before
            // falling through to <Record> — silence on every call.
            expect(actions.some((a) => a.type === 'gather')).toBe(false);
            expect(actions).toContainEqual({ type: 'play', url: DEFAULT_TARGET.audioUrl });

            const record = actions.find((a) => a.type === 'record');
            expect(record?.type === 'record' && record.actionUrl).toContain(
                `promptPostId=${DEFAULT_TARGET.postId}`,
            );
        });

        it('drops the keypad instruction from the greeting, having no keypad to offer', async () => {
            const actions = await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });
            const said = actions.map((a) => (a.type === 'say' ? a.text : '')).join(' ');

            expect(said).toContain('This voicemail is managed by Vox Pop.');
            expect(said).not.toContain('enter it now followed by pound');
            // "Otherwise, please stay on the line" described the very pause this
            // change removes.
            expect(said).not.toContain('stay on the line');
        });

        it('still records when the audio is undecodable and only the title can be spoken', async () => {
            vi.mocked(isTwilioPlayable).mockResolvedValue(false);

            const actions = await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });

            expect(actions.some((a) => a.type === 'gather')).toBe(false);
            expect(actions).toContainEqual({ type: 'say', text: DEFAULT_TARGET.title });
            expect(actions).toContainEqual({ type: 'say', text: 'Please leave a message.' });
            expect(actions.some((a) => a.type === 'record')).toBe(true);
        });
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
