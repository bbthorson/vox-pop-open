import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReplyToTheirPrompt } from './ReplyToTheirPrompt';

/**
 * Replying to someone else's prompt from the dashboard
 * (`specs/drafts/relationship-prompt-depth.md` § 8). The recorder itself
 * (MediaRecorder, the dot) is brand-ui's and has its own tests; it is swapped
 * for a probe so these can drive "a take exists → send" directly.
 */

const mockUpload = vi.fn();
const mockPostData = vi.fn();
const mockApi = { postData: (...args: unknown[]) => mockPostData(...args), raw: vi.fn() };

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => mockApi,
}));
vi.mock('@vox-pop/bff-client/upload-audio', () => ({
    uploadAudioViaBff: (...args: unknown[]) => mockUpload(...args),
}));
vi.mock('@vox-pop/brand-ui', async (orig) => ({
    ...(await orig<typeof import('@vox-pop/brand-ui')>()),
    RecordingContent: ({
        onRecordingComplete,
        onAccept,
        onDiscard,
        hasRecording,
        acceptLabel,
        maxDurationMs,
    }: {
        onRecordingComplete: (b: Blob) => void;
        onAccept?: () => void;
        onDiscard: () => void;
        hasRecording: boolean;
        acceptLabel?: string;
        maxDurationMs: number;
    }) => (
        <div data-testid="recorder" data-max={maxDurationMs}>
            <button onClick={() => onRecordingComplete(new Blob(['take'], { type: 'audio/webm' }))}>record take</button>
            {hasRecording && <button onClick={onAccept}>{acceptLabel}</button>}
            {hasRecording && <button onClick={onDiscard}>discard</button>}
        </div>
    ),
}));

const BLOB_REF = {
    $type: 'blob',
    ref: { $link: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy' },
    mimeType: 'audio/webm',
    size: 4,
};

function renderReply() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(
        <QueryClientProvider client={queryClient}>
            <ReplyToTheirPrompt promptId="p2" recipientLabel="Alice" />
        </QueryClientProvider>,
    );
}

const idempotencyKeys = () =>
    mockPostData.mock.calls.map(([, , init]) => (init as { headers: Record<string, string> }).headers['Idempotency-Key']);

describe('ReplyToTheirPrompt', () => {
    beforeEach(() => {
        mockUpload.mockReset().mockResolvedValue(BLOB_REF);
        mockPostData.mockReset().mockResolvedValue({ postId: 'r-new' });
    });

    it('uploads into the prompt reply space, posts the reply, and confirms', async () => {
        renderReply();
        expect(screen.getByTestId('recorder').getAttribute('data-max')).toBe(String(5 * 60 * 1000));

        fireEvent.click(screen.getByText('record take'));
        fireEvent.click(screen.getByText('Send reply to Alice'));

        expect(await screen.findByText(/Sent\. Alice will hear it in their inbox\./)).toBeDefined();
        // `parentPostId` on the upload is what stores the audio privately.
        expect(mockUpload).toHaveBeenCalledWith(expect.any(Blob), mockApi.raw, 'reply.webm', { parentPostId: 'p2' });
        expect(mockPostData).toHaveBeenCalledWith(
            '/replies',
            { parentPostId: 'p2', text: '', embed: { $type: 'dev.antiphony.embed.audio', audio: BLOB_REF } },
            { headers: { 'Idempotency-Key': expect.any(String) } },
        );
    });

    it('shows the failure and retries the SAME take under the SAME idempotency key', async () => {
        mockPostData.mockRejectedValueOnce(new Error('Antiphony upstream error'));
        renderReply();

        fireEvent.click(screen.getByText('record take'));
        fireEvent.click(screen.getByText('Send reply to Alice'));
        expect(await screen.findByTestId('reply-send-error')).toHaveTextContent('Antiphony upstream error');

        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByTestId('reply-sent')).toBeDefined();

        const [first, second] = idempotencyKeys();
        expect(first).toBeTruthy();
        expect(second).toBe(first);
    });

    it('gives a new recording a new idempotency key', async () => {
        renderReply();

        fireEvent.click(screen.getByText('record take'));
        fireEvent.click(screen.getByText('Send reply to Alice'));
        await screen.findByTestId('reply-sent');

        fireEvent.click(screen.getByRole('button', { name: 'Record another reply' }));
        fireEvent.click(screen.getByText('record take'));
        fireEvent.click(screen.getByText('Send reply to Alice'));
        await waitFor(() => expect(mockPostData).toHaveBeenCalledTimes(2));

        const [first, second] = idempotencyKeys();
        expect(second).not.toBe(first);
    });

    it('sends nothing until there is a take, and nothing after a discard', () => {
        renderReply();
        expect(screen.queryByText('Send reply to Alice')).toBeNull();

        fireEvent.click(screen.getByText('record take'));
        fireEvent.click(screen.getByText('discard'));
        expect(screen.queryByText('Send reply to Alice')).toBeNull();
        expect(mockUpload).not.toHaveBeenCalled();
    });
});
