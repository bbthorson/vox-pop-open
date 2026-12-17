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
vi.mock('./playable-audio.js', () => ({ isTwilioPlayable: vi.fn() }));

const { IvrService } = await import('./ivr-service.js');
const { apiRequest } = await import('./api-client.js');
const { fetchTwilioRecording } = await import('./twilio-recording.js');
const { isTwilioPlayable } = await import('./playable-audio.js');

const ivr = new IvrService();

const BLOB = { $type: 'blob', ref: { $link: 'bafyCID' }, mimeType: 'audio/mpeg', size: 3 };

const DEFAULT_TARGET = { postId: 'post_default', title: 'Ask me anything', audioUrl: 'https://cdn/greeting.mp3' };
const EXT_TARGET = { postId: 'post_ext', title: 'Best concert ever', extension: '101' };

/**
 * A prompt whose audio is Antiphony's audio proxy — the only shape
 * `buildRenditionUrl` can derive a rendition from since `apps/audio-rendition`
 * was deleted. `DEFAULT_TARGET.audioUrl` is a plain CDN URL and deliberately
 * stays that way: it stands in for a source with no rendition available.
 */
const ANTIPHONY_AUDIO = 'https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2Fbafkreiabc';
const ANTIPHONY_TARGET = { postId: 'post_default', title: 'Ask me anything', audioUrl: ANTIPHONY_AUDIO };

/** Route the default prompt to audio Antiphony can render. */
const routeAntiphonyAudio = () =>
    routeApi({
        '/api/v1/system/voicemail/routing': {
            success: true,
            data: { default: ANTIPHONY_TARGET, options: [EXT_TARGET] },
        },
    });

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
            // `isNewUser: true` — the default fixture is a first-time caller,
            // which is the only case that gets an invite SMS.
            return { success: true, data: { uid: 'uid_from_phone', isNewUser: true } };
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
        vi.stubEnv('ANTIPHONY_RENDITIONS', 'true');
        routeAntiphonyAudio();
        // Source is webm (unplayable); Antiphony's `?format=mp3` answers with mp3.
        vi.mocked(isTwilioPlayable).mockImplementation(async (url: string) => url.includes('format=mp3'));

        try {
            const actions = await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });
            const gather = actions.find((a) => a.type === 'gather');
            const played = gather?.type === 'gather' ? gather.actions.find((a) => a.type === 'play') : undefined;

            // An append to the proxy URL, not a second service in the path.
            const url = played?.type === 'play' ? played.url : '';
            expect(url).toContain('api.antiphony.dev/api/v1/audio');
            expect(new URL(url).searchParams.get('format')).toBe('mp3');
            expect(new URL(url).searchParams.get('url')).toBe('blobs/voxpop/bafkreiabc');
        } finally {
            vi.stubEnv('ANTIPHONY_RENDITIONS', undefined);
        }
    });

    it('speaks the title when the source has no rendition to fall back on', async () => {
        // `apps/audio-rendition` used to catch exactly this: a source Antiphony
        // will not serve. It is deleted, so there is no second provider and the
        // caller hears the title rather than a minute of static.
        vi.stubEnv('ANTIPHONY_RENDITIONS', 'true');
        vi.mocked(isTwilioPlayable).mockResolvedValue(false);

        try {
            const actions = await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });
            const gather = actions.find((a) => a.type === 'gather');
            const children = gather?.type === 'gather' ? gather.actions : [];

            expect(children.some((a) => a.type === 'play')).toBe(false);
            expect(children).toContainEqual({ type: 'say', text: DEFAULT_TARGET.title });
        } finally {
            vi.stubEnv('ANTIPHONY_RENDITIONS', undefined);
        }
    });

    it('warms the rendition cache and speaks the title when it is not ready yet', async () => {
        vi.stubEnv('ANTIPHONY_RENDITIONS', 'true');
        routeAntiphonyAudio();
        // Neither the source nor the (not-yet-built) rendition is playable.
        vi.mocked(isTwilioPlayable).mockResolvedValue(false);
        const warm = vi.fn().mockResolvedValue({ ok: true });
        vi.stubGlobal('fetch', warm);
        const defer = vi.fn();

        try {
            const actions = await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop', defer });
            const gather = actions.find((a) => a.type === 'gather');
            const children = gather?.type === 'gather' ? gather.actions : [];

            expect(children.some((a) => a.type === 'play')).toBe(false);
            expect(children).toContainEqual({ type: 'say', text: DEFAULT_TARGET.title });
            // A cold rendition must not block the call, but it should be built
            // in the background so the NEXT caller hears the real audio.
            expect(warm).toHaveBeenCalledWith(
                expect.stringContaining('format=mp3'),
                expect.objectContaining({ method: 'HEAD' }),
            );
            // Handed to `waitUntil`, or the Worker cuts the warm off with the
            // response and the cache never fills.
            expect(defer).toHaveBeenCalledWith(expect.any(Promise));
        } finally {
            vi.stubEnv('ANTIPHONY_RENDITIONS', undefined);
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

    it('gives the rendition probe a longer budget than the shared default', async () => {
        vi.stubEnv('ANTIPHONY_RENDITIONS', 'true');
        routeAntiphonyAudio();
        vi.mocked(isTwilioPlayable).mockImplementation(async (url: string) => url.includes('format=mp3'));

        try {
            await ivr.handleIncomingCall({ toAddress: 'sip:alice@voxpop' });

            // The shared 2s default is right for the original (an object that
            // answers immediately) and wrong for a rendition, which is
            // transcoded on demand. The 5s was measured against the old Cloud
            // Run transcoder's cold start (1.856s, which lost to the 2s budget);
            // Antiphony transcodes on demand too, so the budget still applies —
            // see the constant's comment for why it was kept rather than retuned.
            expect(isTwilioPlayable).toHaveBeenCalledWith(expect.stringContaining('format=mp3'), {
                method: 'HEAD',
                timeoutMs: 5000,
            });
        } finally {
            vi.stubEnv('ANTIPHONY_RENDITIONS', undefined);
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
    it('plays the extension prompt audio and records against its post id', async () => {
        routeApi({
            '/api/v1/system/voicemail/routing': {
                success: true,
                data: {
                    default: DEFAULT_TARGET,
                    options: [{ ...EXT_TARGET, audioUrl: 'https://cdn/ext.mp3' }],
                },
            },
        });

        const actions = await ivr.handleDigitInput({ userId: 'owner', digits: '101' });

        expect(actions).toContainEqual({ type: 'play', url: 'https://cdn/ext.mp3' });
        expect(actions.some((a) => a.type === 'say' && a.text.includes(EXT_TARGET.title))).toBe(false);

        const record = actions.find((a) => a.type === 'record');
        expect(record?.type === 'record' && record.actionUrl).toContain(`promptPostId=${EXT_TARGET.postId}`);
    });

    it('plays the mp3 rendition when the extension prompt audio is not directly Twilio-playable', async () => {
        vi.stubEnv('ANTIPHONY_RENDITIONS', 'true');
        routeApi({
            '/api/v1/system/voicemail/routing': {
                success: true,
                data: {
                    default: DEFAULT_TARGET,
                    options: [{ ...EXT_TARGET, audioUrl: ANTIPHONY_AUDIO }],
                },
            },
        });
        vi.mocked(isTwilioPlayable).mockImplementation(async (url: string) => url.includes('format=mp3'));

        try {
            const actions = await ivr.handleDigitInput({ userId: 'owner', digits: '101' });
            const played = actions.find((a) => a.type === 'play');
            const url = played?.type === 'play' ? played.url : '';

            expect(url).toContain('api.antiphony.dev/api/v1/audio');
            expect(new URL(url).searchParams.get('format')).toBe('mp3');
            expect(new URL(url).searchParams.get('url')).toBe('blobs/voxpop/bafkreiabc');
            expect(actions.some((a) => a.type === 'say' && a.text.includes(EXT_TARGET.title))).toBe(false);
        } finally {
            vi.stubEnv('ANTIPHONY_RENDITIONS', undefined);
        }
    });

    it('warms the rendition cache via defer and speaks the title when the rendition is not ready yet', async () => {
        vi.stubEnv('ANTIPHONY_RENDITIONS', 'true');
        routeApi({
            '/api/v1/system/voicemail/routing': {
                success: true,
                data: {
                    default: DEFAULT_TARGET,
                    options: [{ ...EXT_TARGET, audioUrl: ANTIPHONY_AUDIO }],
                },
            },
        });
        vi.mocked(isTwilioPlayable).mockResolvedValue(false);
        const warm = vi.fn().mockResolvedValue({ ok: true });
        vi.stubGlobal('fetch', warm);
        const defer = vi.fn();

        try {
            const actions = await ivr.handleDigitInput({ userId: 'owner', digits: '101', defer });

            expect(actions.some((a) => a.type === 'play')).toBe(false);
            expect(actions).toContainEqual({ type: 'say', text: EXT_TARGET.title });
            expect(actions).toContainEqual({ type: 'say', text: 'Please leave a message.' });
            expect(warm).toHaveBeenCalledWith(
                expect.stringContaining('format=mp3'),
                expect.objectContaining({ method: 'HEAD' }),
            );
            expect(defer).toHaveBeenCalledWith(expect.any(Promise));
        } finally {
            vi.stubEnv('ANTIPHONY_RENDITIONS', undefined);
            vi.unstubAllGlobals();
        }
    });

    it('speaks the title and records when the extension prompt has no audio', async () => {
        const actions = await ivr.handleDigitInput({ userId: 'owner', digits: '101' });

        expect(actions.some((a) => a.type === 'play')).toBe(false);
        expect(actions).toContainEqual({ type: 'say', text: EXT_TARGET.title });
        expect(actions).toContainEqual({ type: 'say', text: 'Please leave a message.' });

        const record = actions.find((a) => a.type === 'record');
        expect(record?.type === 'record' && record.actionUrl).toContain(`promptPostId=${EXT_TARGET.postId}`);
    });

    it('announces organization team access after the prompt audio and before recording', async () => {
        routeApi({
            '/api/v1/system/voicemail/routing': {
                success: true,
                data: {
                    default: DEFAULT_TARGET,
                    options: [{ ...EXT_TARGET, audioUrl: 'https://cdn/ext.mp3', orgName: 'Vergecast' }],
                },
            },
        });

        const actions = await ivr.handleDigitInput({ userId: 'owner', digits: '101' });

        expect(actions.map((a) => a.type)).toEqual(['play', 'say', 'record']);
        expect(actions[1]).toEqual({ type: 'say', text: "Your reply goes to Vergecast's team." });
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

    it("uploads into the prompt's reply space by naming the prompt as the parent", async () => {
        await ivr.handleRecordingComplete(ctx);

        const upload = callTo('/api/v1/system/audio/upload');
        const form = (upload.options as { formData: FormData }).formData;
        expect(form.get('parentPostId')).toBe('post_ext');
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
        routeApi({ '/api/v1/system/users/by-phone': Promise.reject(new Error('database down')) });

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

    it('writes the reply without sending any invite SMS', async () => {
        routeApi({
            '/api/v1/system/users/by-phone': {
                success: true,
                data: { uid: 'uid_from_phone', isNewUser: true },
            },
        });

        const actions = await ivr.handleRecordingComplete(ctx);

        expect(callTo('/api/v1/system/replies').options).toMatchObject({
            body: { authorUid: 'uid_from_phone' },
        });
        expect(actions).toContainEqual({ type: 'hangup' });
    });

    it('resolves dotted ATProto handles in sip: and sips: URIs', async () => {
        routeApi({
            '/api/v1/users/bbthorson.bsky.social': {
                success: true,
                data: { id: 'u-bb', handle: 'bbthorson.bsky.social', displayName: 'Ben' },
            },
        });

        expect(
            await ivr.resolveUserFromCall({ toAddress: 'sip:bbthorson.bsky.social@sip.voxpop.audio' }),
        ).toEqual({ id: 'u-bb', handle: 'bbthorson.bsky.social', displayName: 'Ben' });

        expect(
            await ivr.resolveUserFromCall({ toAddress: 'sips:bbthorson.bsky.social@sip.voxpop.audio' }),
        ).toEqual({ id: 'u-bb', handle: 'bbthorson.bsky.social', displayName: 'Ben' });
    });
});
