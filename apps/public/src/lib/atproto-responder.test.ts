import { describe, it, expect, vi, beforeEach } from 'vitest';

const { completeAtprotoSignIn } = vi.hoisted(() => ({ completeAtprotoSignIn: vi.fn() }));
vi.mock('@vox-pop/web-auth/lib/auth/http-otp-adapter', () => ({ completeAtprotoSignIn }));

import {
    finishAtprotoSignIn,
    stageRecording,
    startAtprotoSignIn,
    takeAtprotoReturn,
} from './atproto-responder';

/**
 * The capture surface's half of AT Protocol sign-in for repliers. What matters:
 * the verifier never leaves the browser except in the form body, the return
 * fragment is consumed exactly once, and the recording is staged before the
 * page is left.
 */

const VERIFIER_KEY = 'voxpop_atproto_responder_verifier';

beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState(null, '', '/@creator/p1');
});

describe('startAtprotoSignIn', () => {
    it('keeps a fresh verifier and form-POSTs it, never putting it in a URL', () => {
        const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => undefined);

        startAtprotoSignIn('@replier.bsky.social ', '/@creator/p1?pending=pend_1');

        const verifier = sessionStorage.getItem(VERIFIER_KEY);
        expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);

        const form = submit.mock.contexts[0] as HTMLFormElement;
        expect(form.method).toBe('post');
        expect(form.action).toMatch(/\/api\/v1\/atproto\/authorize-responder$/);
        expect(form.action).not.toContain(verifier!);
        expect(Object.fromEntries(new FormData(form))).toEqual({
            handle: 'replier.bsky.social',
            verifier,
            returnTo: '/@creator/p1?pending=pend_1',
        });
    });
});

describe('takeAtprotoReturn', () => {
    it('reads the code and strips the fragment, so a reload cannot replay it', () => {
        window.history.replaceState(null, '', '/@creator/p1?pending=pend_1#atproto_code=c0de');

        expect(takeAtprotoReturn()).toEqual({ code: 'c0de' });
        expect(window.location.hash).toBe('');
        // The staged recording's id stays for the pending flow.
        expect(window.location.search).toBe('?pending=pend_1');
        expect(takeAtprotoReturn()).toBeNull();
    });

    it('reads an error', () => {
        window.history.replaceState(null, '', '/@creator/p1#atproto_error=handle_not_found');
        expect(takeAtprotoReturn()).toEqual({ error: 'handle_not_found' });
    });

    it('ignores a fragment that is not ours', () => {
        window.history.replaceState(null, '', '/@creator/p1#section');
        expect(takeAtprotoReturn()).toBeNull();
        expect(window.location.hash).toBe('#section');
    });
});

describe('finishAtprotoSignIn', () => {
    it('redeems with the kept verifier, once', async () => {
        sessionStorage.setItem(VERIFIER_KEY, 'the-verifier');
        completeAtprotoSignIn.mockResolvedValue({ ok: true, value: undefined });

        expect(await finishAtprotoSignIn('c0de')).toEqual({ ok: true });
        expect(completeAtprotoSignIn).toHaveBeenCalledWith('c0de', 'the-verifier');
        expect(sessionStorage.getItem(VERIFIER_KEY)).toBeNull();
    });

    it('fails without redeeming when this tab holds no verifier', async () => {
        const result = await finishAtprotoSignIn('c0de');
        expect(result.ok).toBe(false);
        expect(completeAtprotoSignIn).not.toHaveBeenCalled();
    });
});

describe('stageRecording', () => {
    it('stages the recording against the prompt and answers its pendingId', async () => {
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(JSON.stringify({ success: true, data: { pendingId: 'pend_1' } }), { status: 200 }),
        );
        vi.stubGlobal('fetch', fetchMock);

        expect(await stageRecording(new Blob(['x'], { type: 'audio/webm' }), 'p1')).toBe('pend_1');
        const [url, init] = fetchMock.mock.calls[0];
        expect(String(url)).toMatch(/\/audio\/upload-pending$/);
        expect((init.body as FormData).get('promptId')).toBe('p1');
    });

    it('surfaces the server reason when staging fails', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(
                new Response(JSON.stringify({ success: false, error: { message: 'Too many uploads' } }), {
                    status: 429,
                }),
            ),
        );
        await expect(stageRecording(new Blob(['x']), 'p1')).rejects.toThrow('Too many uploads');
    });
});
