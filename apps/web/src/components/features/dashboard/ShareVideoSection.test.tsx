import React from 'react';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { PromptView, ProfileView } from 'shared/types/views';
import { ApiError } from '@vox-pop/bff-client/client';
import { detectShareVideoSupport } from '@/lib/share-video/support';
import { endCardLink } from '@/lib/share-video/timeline';
import { promptPublicUrl } from '@/lib/prompt-share';
import { renderShareVideo, shareVideoFilename } from '@/lib/share-video/render';
import { SharePromptDialog } from './SharePromptDialog';
import {
    ShareVideoSection,
    TRANSCRIPT_POLL_MS,
    TRANSCRIPT_WAIT_TIMEOUT_MS,
    canMakeShareVideo,
    promptAudioPath,
    shareVideoInput,
    usePromptAwaitingTranscript,
} from './ShareVideoSection';

// One stable client for the whole file: the section re-subscribes its polling
// when the client's identity changes, so a fresh object per render would loop.
const api = vi.hoisted(() => ({ getData: vi.fn(), postData: vi.fn(), getBlob: vi.fn() }));
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => api,
}));

// Real detection by default (jsdom has no WebCodecs, so: unsupported); a test
// that needs a capable browser overrides it.
vi.mock('@/lib/share-video/support', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/share-video/support')>();
    return { ...actual, detectShareVideoSupport: vi.fn(actual.detectShareVideoSupport) };
});

// The real renderer needs WebCodecs; what these tests exercise is the section
// around it, so it just hands back a small mp4-typed Blob.
vi.mock('@/lib/share-video/render', () => ({
    renderShareVideo: vi.fn(async () => new Blob(['mp4'], { type: 'video/mp4' })),
    shareVideoFilename: vi.fn((_handle: string, _title: string, format?: string) =>
        format === 'portrait' ? 'alice-tip-vertical.mp4' : 'alice-tip.mp4',
    ),
}));

function makePrompt(overrides?: Partial<PromptView>): PromptView {
    return {
        record: {
            id: 'p-1',
            authorId: 'u-1',
            title: 'What is one tip for a first-time guest?',
            status: 'live',
            createdAt: new Date(),
            audioUrl: 'https://api.antiphony.dev/api/v1/audio?url=blobs/app/cid',
            waveformPeaks: [0.1, 0.4],
        },
        author: { id: 'u-1', handle: 'alice', avatarUrl: null } as unknown as ProfileView,
        replyCount: 0,
        likeCount: 0,
        visibility: 'public',
        viewerIsAuthor: true,
        durationMs: 30_000,
        transcriptSegments: [{ startMs: 0, endMs: 1000, text: 'Hi' }],
        ...overrides,
    } as unknown as PromptView;
}

describe('canMakeShareVideo', () => {
    it('is offered to the prompt author only', () => {
        expect(canMakeShareVideo(makePrompt())).toBe(true);
        expect(canMakeShareVideo(makePrompt({ viewerIsAuthor: false }))).toBe(false);
        expect(canMakeShareVideo(makePrompt({ viewerIsAuthor: undefined }))).toBe(false);
    });
});

const noApi = { getBlob: vi.fn() };

describe('shareVideoInput', () => {
    it('reads captions and waveform from what Antiphony produced', () => {
        const input = shareVideoInput(makePrompt(), noApi);
        expect(input.segments).toEqual([{ startMs: 0, endMs: 1000, text: 'Hi' }]);
        expect(input.waveformPeaks).toEqual([0.1, 0.4]);
        expect(input.handle).toBe('alice');
        // The prompt's own link, scheme dropped (the end card has no use for it).
        expect(input.link).toBe(endCardLink(promptPublicUrl(makePrompt()), 'alice'));
        expect(input.link).toContain('p-1');
        expect(input.link).not.toMatch(/^https?:/);
    });

    it("fetches the audio through the BFF's author-only route, never from the Antiphony URL", async () => {
        const bytes = new Uint8Array([1, 2, 3]);
        // jsdom's Blob has no `arrayBuffer()`; browsers all do.
        const getBlob = vi.fn(async () =>
            Object.assign(new Blob([bytes], { type: 'audio/webm' }), { arrayBuffer: async () => bytes.buffer }),
        );
        const signal = new AbortController().signal;

        const input = shareVideoInput(makePrompt(), { getBlob });
        const out = await input.fetchAudio(signal);

        expect(getBlob).toHaveBeenCalledWith('/prompts/p-1/audio', { signal });
        expect(new Uint8Array(out)).toEqual(bytes);
        expect(JSON.stringify(getBlob.mock.calls)).not.toContain('antiphony.dev');
    });

    it('encodes the prompt id into the path', () => {
        expect(promptAudioPath('a/b?c')).toBe('/prompts/a%2Fb%3Fc/audio');
    });
});

describe('SharePromptDialog share video', () => {
    it('shows the action to the author, explained as unavailable where WebCodecs is missing', async () => {
        // jsdom has no WebCodecs, which is exactly the unsupported-browser case.
        render(<SharePromptDialog prompt={makePrompt()} open onOpenChange={() => {}} />);
        expect(await screen.findByTestId('share-video-blocked')).toBeDefined();
        const button = screen.getByTestId('share-video-button');
        expect(button.hasAttribute('disabled')).toBe(true);
        expect(screen.getByText(/can't make videos/)).toBeDefined();
    });

    it('does not show the action to anyone but the author', () => {
        render(
            <SharePromptDialog
                prompt={makePrompt({ viewerIsAuthor: false })}
                open
                onOpenChange={() => {}}
            />,
        );
        expect(screen.queryByTestId('share-video-section')).toBeNull();
    });

    it('explains legacy over-length prompts instead of failing', async () => {
        render(
            <SharePromptDialog
                prompt={makePrompt({ durationMs: 400_000 })}
                open
                onOpenChange={() => {}}
            />,
        );
        expect(await screen.findByText(/too long for a social video/)).toBeDefined();
    });
});

describe('share video and a transcript still being made', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    /** What `GET /prompts/{id}` returns once Antiphony has transcribed it. */
    const transcribedWire = {
        uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/p-1',
        cid: 'bafyprompt',
        kind: 'prompt',
        authorId: 'u-1',
        authorDid: 'did:plc:alice',
        record: { text: 'What is one tip?', title: 'What is one tip?', createdAt: new Date() },
        embed: {
            $type: 'dev.antiphony.embed.audio#view',
            url: 'https://signed.example.com/p.webm?sig=x',
            durationMs: 30_000,
            transcript: { segments: [{ startMs: 0, endMs: 1000, text: 'Hello there' }] },
            processing: { transcribe: 'ready' },
        },
        viewer: { isAuthor: true, canReply: true },
        replyCount: 0,
    };

    it('waits, explaining why, instead of offering a video with no captions', async () => {
        vi.mocked(detectShareVideoSupport).mockResolvedValue({ ok: true });
        render(
            <SharePromptDialog
                prompt={makePrompt({ transcriptStatus: 'pending', transcriptSegments: undefined })}
                open
                onOpenChange={() => {}}
            />,
        );
        expect(await screen.findByText(/captions are still being made/)).toBeDefined();
        expect(screen.getByTestId('share-video-button').hasAttribute('disabled')).toBe(true);
    });

    it('says plainly when the transcript failed, and still offers the video', async () => {
        vi.mocked(detectShareVideoSupport).mockResolvedValue({ ok: true });
        render(
            <SharePromptDialog
                prompt={makePrompt({ transcriptStatus: 'failed', transcriptSegments: undefined })}
                open
                onOpenChange={() => {}}
            />,
        );
        expect((await screen.findByTestId('share-video-no-captions')).textContent).toMatch(/couldn't be made/);
        expect(screen.queryByTestId('share-video-blocked')).toBeNull();
    });

    it('re-reads the prompt until the transcript lands, then stops', async () => {
        vi.useFakeTimers();
        const getData = vi.fn(async () => transcribedWire);
        const pending = makePrompt({ transcriptStatus: 'pending', transcriptSegments: undefined });
        const { result } = renderHook(() => usePromptAwaitingTranscript(pending, { getData }));
        expect(result.current.transcriptStatus).toBe('pending');

        await act(() => vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS));
        expect(getData).toHaveBeenCalledWith('/prompts/p-1');
        expect(result.current.transcriptStatus).toBe('ready');
        expect(result.current.transcriptSegments).toEqual([{ startMs: 0, endMs: 1000, text: 'Hello there' }]);

        await act(() => vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS * 3));
        expect(getData).toHaveBeenCalledTimes(1);
    });

    it('never polls a prompt whose transcript is settled', async () => {
        vi.useFakeTimers();
        const getData = vi.fn();
        renderHook(() => usePromptAwaitingTranscript(makePrompt({ transcriptStatus: 'ready' }), { getData }));
        await act(() => vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS * 3));
        expect(getData).not.toHaveBeenCalled();
    });
});

describe('ShareVideoSection result', () => {
    const createObjectURL = vi.fn(() => 'blob:share-video');
    const revokeObjectURL = vi.fn();

    beforeEach(() => {
        vi.mocked(detectShareVideoSupport).mockResolvedValue({ ok: true });
        // jsdom has no object URLs; a subclass keeps `new URL(...)` working.
        vi.stubGlobal(
            'URL',
            class extends URL {
                static createObjectURL = createObjectURL;
                static revokeObjectURL = revokeObjectURL;
            },
        );
    });

    /** Stubs the navigator features the section looks at. */
    function stubNavigator(features: {
        share?: ReturnType<typeof vi.fn>;
        canShare?: ReturnType<typeof vi.fn>;
        writeText?: ReturnType<typeof vi.fn>;
    }) {
        vi.stubGlobal('navigator', {
            userAgent: 'test',
            share: features.share,
            canShare: features.canShare,
            clipboard: features.writeText ? { writeText: features.writeText } : undefined,
        });
    }

    /** Renders the section and makes a video. Auto-downloads are the anchor clicks. */
    async function makeVideo(prompt: PromptView = makePrompt()) {
        const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        render(<ShareVideoSection prompt={prompt} />);
        const button = await screen.findByTestId('share-video-button');
        await vi.waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
        fireEvent.click(button);
        await screen.findByTestId('share-video-player');
        return { anchorClick };
    }

    it('plays the result in the dialog and downloads it where sharing is unavailable', async () => {
        stubNavigator({});
        const { anchorClick } = await makeVideo();
        const player = screen.getByTestId('share-video-player');
        expect(player.getAttribute('src')).toBe('blob:share-video');
        expect(player.hasAttribute('controls')).toBe(true);
        expect(player.getAttribute('aria-label')).toBeTruthy();
        expect(anchorClick).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('status').textContent).toBe('Saved alice-tip.mp4.');
        expect(screen.queryByTestId('share-video-share')).toBeNull();
    });

    it('offers Share, and does not auto-download, where the browser can share the file', async () => {
        const share = vi.fn(async () => {});
        const canShare = vi.fn(() => true);
        stubNavigator({ share, canShare });
        const { anchorClick } = await makeVideo();

        expect(anchorClick).not.toHaveBeenCalled();
        expect(screen.getByRole('status').textContent).toBe('Your video is ready.');

        fireEvent.click(screen.getByTestId('share-video-share'));
        await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(1));
        const arg = (share.mock.calls[0] as unknown[])[0] as {
            files: File[];
            title: string;
            text: string;
        };
        expect(arg.files).toHaveLength(1);
        expect(arg.files[0]).toBeInstanceOf(File);
        expect(arg.files[0]?.type).toBe('video/mp4');
        expect(arg.files[0]?.name).toBe('alice-tip.mp4');
        expect(arg.title).toBe('What is one tip for a first-time guest?');
        expect(arg.text).toContain('What is one tip for a first-time guest?');
        expect(arg.text).toContain('/@alice');
    });

    it('hides Share when the browser cannot share files', async () => {
        stubNavigator({ share: vi.fn(), canShare: vi.fn(() => false) });
        await makeVideo();
        expect(screen.queryByTestId('share-video-share')).toBeNull();
    });

    it('treats a dismissed share sheet as nothing', async () => {
        const share = vi.fn(async () => {
            throw new DOMException('dismissed', 'AbortError');
        });
        stubNavigator({ share, canShare: vi.fn(() => true) });
        const { anchorClick } = await makeVideo();
        fireEvent.click(screen.getByTestId('share-video-share'));
        await vi.waitFor(() => expect(share).toHaveBeenCalled());
        expect(anchorClick).not.toHaveBeenCalled();
        expect(screen.getByRole('status').textContent).toBe('Your video is ready.');
    });

    it('falls back to a download, saying so, when sharing fails', async () => {
        const share = vi.fn(async () => {
            throw new DOMException('nope', 'NotAllowedError');
        });
        stubNavigator({ share, canShare: vi.fn(() => true) });
        const { anchorClick } = await makeVideo();
        fireEvent.click(screen.getByTestId('share-video-share'));
        await vi.waitFor(() => expect(anchorClick).toHaveBeenCalledTimes(1));
        expect(screen.getByRole('status').textContent).toMatch(/saved to your device/);
    });

    it('copies the alt text and announces it', async () => {
        const writeText = vi.fn(async () => {});
        stubNavigator({ writeText });
        await makeVideo(makePrompt({ transcription: 'Be kind to your guests.' }));
        fireEvent.click(screen.getByTestId('share-video-copy-alt'));
        await vi.waitFor(() =>
            expect(writeText).toHaveBeenCalledWith(
                'What is one tip for a first-time guest?. Be kind to your guests.',
            ),
        );
        await vi.waitFor(() => expect(screen.getByRole('status').textContent).toBe('Alt text copied.'));
    });

    it('says so when the clipboard is unavailable', async () => {
        stubNavigator({});
        await makeVideo();
        fireEvent.click(screen.getByTestId('share-video-copy-alt'));
        await vi.waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Could not copy/));
    });

    it('offers the captions file only when there are segments', async () => {
        stubNavigator({});
        await makeVideo();
        expect(screen.getByTestId('share-video-captions-file')).toBeDefined();
    });

    it('does not offer a captions file for a prompt with no segments', async () => {
        stubNavigator({});
        await makeVideo(makePrompt({ transcriptSegments: undefined, transcriptStatus: 'failed' }));
        expect(screen.queryByTestId('share-video-captions-file')).toBeNull();
        expect(screen.getByTestId('share-video-copy-alt')).toBeDefined();
    });
});

describe('ShareVideoSection with a stuck transcript', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    const pendingPrompt = () => makePrompt({ transcriptStatus: 'pending', transcriptSegments: undefined });

    async function renderPending() {
        vi.mocked(detectShareVideoSupport).mockResolvedValue({ ok: true });
        vi.useFakeTimers();
        await act(async () => {
            render(<ShareVideoSection prompt={pendingPrompt()} />);
        });
    }

    it('unlocks the action, with an explanation, after the wait times out', async () => {
        await renderPending();
        expect(screen.getByTestId('share-video-button').hasAttribute('disabled')).toBe(true);
        expect(screen.queryByTestId('share-video-slow')).toBeNull();

        await act(() => vi.advanceTimersByTimeAsync(TRANSCRIPT_WAIT_TIMEOUT_MS));

        expect(screen.getByTestId('share-video-button').hasAttribute('disabled')).toBe(false);
        expect(screen.getByTestId('share-video-button').textContent).toMatch(/Download share video/);
        expect(screen.getByTestId('share-video-slow').textContent).toMatch(
            /The captions are taking longer than usual\. You can make the video now without them, or wait\./,
        );
        expect(screen.queryByTestId('share-video-blocked')).toBeNull();
    });

    it('lets the creator skip the wait while the transcript is pending', async () => {
        const { renderShareVideo } = await import('@/lib/share-video/render');
        await renderPending();
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        vi.stubGlobal(
            'URL',
            class extends URL {
                static createObjectURL = () => 'blob:x';
                static revokeObjectURL = () => {};
            },
        );

        await act(async () => {
            fireEvent.click(screen.getByTestId('share-video-skip-captions'));
        });
        expect(renderShareVideo).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('share-video-skip-captions')).toBeNull();
    });
});

describe('ShareVideoSection add captions', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    const older = (over?: Partial<PromptView>) =>
        makePrompt({ transcriptStatus: undefined, transcriptSegments: undefined, ...over });

    const wire = (transcribe: string, segments?: { startMs: number; endMs: number; text: string }[]) => ({
        uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/p-1',
        cid: 'bafyprompt',
        kind: 'prompt',
        authorId: 'u-1',
        authorDid: 'did:plc:alice',
        record: { text: 'What is one tip?', title: 'What is one tip?', createdAt: new Date() },
        embed: {
            $type: 'dev.antiphony.embed.audio#view',
            url: 'https://signed.example.com/p.webm?sig=x',
            durationMs: 30_000,
            ...(segments ? { transcript: { segments } } : {}),
            processing: { transcribe },
        },
        viewer: { isAuthor: true, canReply: true },
        replyCount: 0,
    });

    async function renderOlder(prompt: PromptView = older()) {
        vi.mocked(detectShareVideoSupport).mockResolvedValue({ ok: true });
        await act(async () => {
            render(<ShareVideoSection prompt={prompt} />);
        });
    }

    it.each([
        ['has no status', undefined],
        ['failed', 'failed'],
        ['was skipped', 'skipped'],
    ] as const)('offers Add captions beside the note when the transcript %s', async (_label, status) => {
        await renderOlder(older({ transcriptStatus: status }));
        expect(screen.getByTestId('share-video-no-captions')).toBeDefined();
        expect(screen.getByTestId('share-video-add-captions').hasAttribute('disabled')).toBe(false);
    });

    it('does not offer it when there are captions, or while they are being made', async () => {
        await renderOlder(makePrompt());
        expect(screen.queryByTestId('share-video-add-captions')).toBeNull();
    });

    it('does not offer it while a transcript is pending', async () => {
        await renderOlder(older({ transcriptStatus: 'pending' }));
        expect(screen.queryByTestId('share-video-add-captions')).toBeNull();
    });

    it('asks the BFF, disables the button while the request is in flight, then waits for the transcript', async () => {
        vi.useFakeTimers();
        let resolve!: (v: { transcriptStatus: string }) => void;
        api.postData.mockReturnValue(new Promise((r) => (resolve = r)));
        api.getData.mockResolvedValue(wire('ready', [{ startMs: 0, endMs: 1000, text: 'Hello there' }]));
        await renderOlder();

        await act(async () => {
            fireEvent.click(screen.getByTestId('share-video-add-captions'));
        });
        expect(api.postData).toHaveBeenCalledWith('/prompts/p-1/transcribe');
        expect(screen.getByTestId('share-video-add-captions').hasAttribute('disabled')).toBe(true);
        expect(screen.getByRole('status').textContent).toBe('Asking for captions…');

        await act(async () => resolve({ transcriptStatus: 'pending' }));
        // The pending path takes over: the video action waits, and polling starts.
        expect(screen.getByTestId('share-video-blocked').textContent).toMatch(/captions are still being made/);
        expect(screen.getByTestId('share-video-skip-captions')).toBeDefined();
        expect(screen.getByRole('status').textContent).toBe('Captions requested.');

        await act(() => vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS));
        expect(api.getData).toHaveBeenCalledWith('/prompts/p-1');
        expect(screen.queryByTestId('share-video-blocked')).toBeNull();
        expect(screen.getByTestId('share-video-button').hasAttribute('disabled')).toBe(false);
        expect(screen.getByRole('status').textContent).toBe('Captions are ready.');
        expect(api.postData).toHaveBeenCalledTimes(1);
    });

    it('re-reads the prompt when upstream says the transcript is already ready', async () => {
        vi.useFakeTimers();
        api.postData.mockResolvedValue({ transcriptStatus: 'ready' });
        api.getData.mockResolvedValue(wire('ready', [{ startMs: 0, endMs: 1000, text: 'Hi' }]));
        await renderOlder();
        await act(async () => {
            fireEvent.click(screen.getByTestId('share-video-add-captions'));
        });
        await act(() => vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS));
        expect(screen.queryByTestId('share-video-no-captions')).toBeNull();
    });

    it('starts the wait timeout from the request, not from mount', async () => {
        vi.useFakeTimers();
        api.postData.mockResolvedValue({ transcriptStatus: 'pending' });
        api.getData.mockResolvedValue(wire('pending'));
        await renderOlder();

        // Most of a wait passes before the creator asks.
        await act(() => vi.advanceTimersByTimeAsync(TRANSCRIPT_WAIT_TIMEOUT_MS - 1_000));
        await act(async () => {
            fireEvent.click(screen.getByTestId('share-video-add-captions'));
        });
        await act(() => vi.advanceTimersByTimeAsync(5_000));
        // Mount's timer has fired by now; it must not unlock a request made seconds ago.
        expect(screen.getByTestId('share-video-button').hasAttribute('disabled')).toBe(true);
        expect(screen.queryByTestId('share-video-slow')).toBeNull();

        await act(() => vi.advanceTimersByTimeAsync(TRANSCRIPT_WAIT_TIMEOUT_MS));
        expect(screen.getByTestId('share-video-button').hasAttribute('disabled')).toBe(false);
        expect(screen.getByTestId('share-video-slow')).toBeDefined();
    });

    it('says to wait when the BFF answers 429, and lets the creator try again', async () => {
        api.postData.mockRejectedValueOnce(new ApiError(429, 'Too many caption requests'));
        await renderOlder();
        await act(async () => {
            fireEvent.click(screen.getByTestId('share-video-add-captions'));
        });
        expect(screen.getByRole('status').textContent).toBe('Too many tries. Wait a few minutes, then try again.');
        expect(screen.getByTestId('share-video-add-captions').hasAttribute('disabled')).toBe(false);
    });

    it('gives one short sentence for any other failure', async () => {
        api.postData.mockRejectedValueOnce(new ApiError(502, 'Antiphony upstream error'));
        await renderOlder();
        await act(async () => {
            fireEvent.click(screen.getByTestId('share-video-add-captions'));
        });
        expect(screen.getByRole('status').textContent).toBe("Couldn't ask for captions. Try again in a minute.");
        expect(screen.getByTestId('share-video-no-captions')).toBeDefined();
    });
});

describe('ShareVideoSection format picker', () => {
    const createObjectURL = vi.fn(() => 'blob:share-video');

    beforeEach(() => {
        vi.stubGlobal(
            'URL',
            class extends URL {
                static createObjectURL = createObjectURL;
                static revokeObjectURL = vi.fn();
            },
        );
        vi.stubGlobal('navigator', { userAgent: 'test' });
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    });

    const radio = (name: RegExp) => screen.getByRole('radio', { name });

    it('lists both shapes, square selected, with the hint for the selected one', async () => {
        vi.mocked(detectShareVideoSupport).mockResolvedValue({ ok: true });
        await act(async () => {
            render(<ShareVideoSection prompt={makePrompt()} />);
        });
        expect(radio(/Square/).getAttribute('aria-checked')).toBe('true');
        expect(radio(/Vertical/).getAttribute('aria-checked')).toBe('false');
        expect(screen.getByTestId('share-video-format-hint').textContent).toMatch(/Bluesky/);

        fireEvent.click(radio(/Vertical/));
        expect(screen.getByTestId('share-video-format-hint').textContent).toMatch(/TikTok/);
    });

    it('renders the chosen shape and names the file for it', async () => {
        vi.mocked(detectShareVideoSupport).mockResolvedValue({ ok: true });
        await act(async () => {
            render(<ShareVideoSection prompt={makePrompt()} />);
        });
        fireEvent.click(radio(/Vertical/));
        const button = screen.getByTestId('share-video-button');
        await vi.waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
        fireEvent.click(button);
        await screen.findByTestId('share-video-player');

        expect(vi.mocked(renderShareVideo).mock.calls.at(-1)?.[1]).toMatchObject({ format: 'portrait' });
        expect(vi.mocked(shareVideoFilename).mock.calls.at(-1)?.[2]).toBe('portrait');
        expect(screen.getByRole('status').textContent).toBe('Saved alice-tip-vertical.mp4.');
        expect(screen.getByTestId('share-video-player').getAttribute('style')).toContain('720 / 1280');
    });

    it('renders the square by default', async () => {
        vi.mocked(detectShareVideoSupport).mockResolvedValue({ ok: true });
        await act(async () => {
            render(<ShareVideoSection prompt={makePrompt()} />);
        });
        const button = screen.getByTestId('share-video-button');
        await vi.waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
        fireEvent.click(button);
        await screen.findByTestId('share-video-player');
        expect(vi.mocked(renderShareVideo).mock.calls.at(-1)?.[1]).toMatchObject({ format: 'square' });
        expect(screen.getByTestId('share-video-player').getAttribute('style')).toContain('720 / 720');
    });

    it('goes back to the make state when the shape changes after a finished video', async () => {
        vi.mocked(detectShareVideoSupport).mockResolvedValue({ ok: true });
        await act(async () => {
            render(<ShareVideoSection prompt={makePrompt()} />);
        });
        const button = screen.getByTestId('share-video-button');
        await vi.waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
        fireEvent.click(button);
        await screen.findByTestId('share-video-player');

        fireEvent.click(radio(/Vertical/));
        expect(screen.queryByTestId('share-video-player')).toBeNull();
        expect(screen.getByTestId('share-video-button').textContent).toMatch(/Download share video/);
    });

    it('probes the chosen shape, and blocks only the one this browser cannot encode', async () => {
        vi.mocked(detectShareVideoSupport).mockImplementation(async (_env, format) =>
            format === 'portrait' ? { ok: false, reason: 'no-h264' } : { ok: true },
        );
        await act(async () => {
            render(<ShareVideoSection prompt={makePrompt()} />);
        });
        expect(screen.queryByTestId('share-video-blocked')).toBeNull();
        expect(detectShareVideoSupport).toHaveBeenLastCalledWith(undefined, 'square');

        await act(async () => {
            fireEvent.click(radio(/Vertical/));
        });
        expect(detectShareVideoSupport).toHaveBeenLastCalledWith(undefined, 'portrait');
        expect(screen.getByTestId('share-video-blocked')).toBeDefined();
        expect(screen.getByTestId('share-video-button').hasAttribute('disabled')).toBe(true);

        await act(async () => {
            fireEvent.click(radio(/Square/));
        });
        expect(screen.queryByTestId('share-video-blocked')).toBeNull();
    });
});
