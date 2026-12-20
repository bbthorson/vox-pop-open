import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

/**
 * The gate's AT Protocol door: offered only when there is a prompt to come back
 * to, and a replier signed in that way confirms by handle, with the consent
 * line, rather than by phone number.
 */

const { authState } = vi.hoisted(() => ({
    authState: { current: { status: 'signed-out' } as unknown },
}));

vi.mock('@vox-pop/web-auth/components/auth/auth-adapter-scope', () => ({
    useAuthState: () => authState.current,
}));
vi.mock('@vox-pop/web-auth/components/auth/use-phone-otp-flow', () => ({
    usePhoneOtpFlow: () => ({
        countryCode: '+1',
        setCountryCode: vi.fn(),
        phoneDigits: '',
        setPhoneDigits: vi.fn(),
        isPhoneComplete: false,
        sentPhoneNumber: null,
        isProcessing: false,
        error: null,
        sendOtp: vi.fn(),
        verifyOtp: vi.fn(),
        resend: vi.fn(),
        resendCooldown: 0,
    }),
}));
vi.mock('@vox-pop/web-auth/components/auth/PhoneInput', () => ({ PhoneInput: () => null }));

const { startAtprotoSignIn, stageRecording } = vi.hoisted(() => ({
    startAtprotoSignIn: vi.fn(),
    stageRecording: vi.fn(),
}));
vi.mock('@/lib/atproto-responder', () => ({ startAtprotoSignIn, stageRecording }));

import { AuthGate } from './AuthGate';

const TARGET = { promptId: 'p1', creatorHandle: 'creator', creatorName: 'Creator' };

beforeEach(() => {
    authState.current = { status: 'signed-out' };
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: null }))));
});

describe('AuthGate — AT Protocol first', () => {
    it('opens on AT Protocol for prompt pages and phone OTP without a prompt', () => {
        const { unmount } = render(<AuthGate onAuthenticated={vi.fn()} replyTarget={TARGET} />);
        expect(screen.getByLabelText('Reply as your atproto account')).toBeTruthy();
        expect(screen.getByText('No account? Use your phone number')).toBeTruthy();

        unmount();
        render(<AuthGate onAuthenticated={vi.fn()} />);
        expect(screen.queryByLabelText('Reply as your atproto account')).toBeNull();
        expect(screen.queryByText(/Sign in with Bluesky or AT Protocol instead/)).toBeNull();
    });

    it('stages the recording, then leaves with a return path that names it', async () => {
        stageRecording.mockResolvedValue('pend_1');
        const blob = new Blob(['x']);
        render(<AuthGate onAuthenticated={vi.fn()} replyTarget={TARGET} audioBlob={blob} />);

        // The consent line names who keeps the reply and what they see.
        expect(screen.getByText(/Creator sees your handle with it/)).toBeTruthy();
        fireEvent.change(screen.getByLabelText('Reply as your atproto account'), { target: { value: 'me.bsky.social' } });
        fireEvent.click(screen.getByText('Continue'));

        await vi.waitFor(() => expect(startAtprotoSignIn).toHaveBeenCalled());
        expect(stageRecording).toHaveBeenCalledWith(blob, 'p1');
        expect(startAtprotoSignIn).toHaveBeenCalledWith('me.bsky.social', '/@creator/p1?pending=pend_1');
        expect(localStorage.getItem('voxpop:reply-auth-method')).toBe('atproto');
    });

    it('remembers phone when previously used on this device', () => {
        localStorage.setItem('voxpop:reply-auth-method', 'phone');
        render(<AuthGate onAuthenticated={vi.fn()} replyTarget={TARGET} />);
        expect(screen.getByText(/Sign in with Bluesky or AT Protocol instead/)).toBeTruthy();
    });

    it('asks a replier signed in with AT Protocol to confirm by handle', () => {
        authState.current = {
            status: 'signed-in',
            user: { uid: 'u1', phoneNumber: null, atprotoHandle: 'me.bsky.social' },
        };
        const onAuthenticated = vi.fn();
        render(<AuthGate onAuthenticated={onAuthenticated} replyTarget={TARGET} />);

        expect(screen.getByText('me.bsky.social')).toBeTruthy();
        expect(screen.getByText(/Creator will see your handle with your reply/)).toBeTruthy();
        expect(screen.getByText('Use a different account')).toBeTruthy();

        fireEvent.click(screen.getByText("That's me"));
        expect(onAuthenticated).toHaveBeenCalled();
    });
});
