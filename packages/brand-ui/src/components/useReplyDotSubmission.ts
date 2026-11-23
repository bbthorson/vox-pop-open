'use client';

import { useCallback, useRef } from 'react';
import type { AuthProvider, AudioUploader, DotsAuthGate } from '../ports';

export type ReplyPhase = 'idle' | 'recording' | 'review' | 'authenticating' | 'sending' | 'success';

/**
 * What the embed tells a visitor whose upload was refused with a 404: the
 * prompt exists no longer for the public (archived, or hidden by an operator),
 * or never did. The API answers all of those the same way on purpose, so the
 * copy does not try to tell them apart.
 */
export const PROMPT_CLOSED_MESSAGE = 'This prompt isn’t taking replies any more.';

export interface UseReplyDotSubmissionOptions {
    promptId: string;
    audioBlob: Blob | null;
    isEmbed: boolean;
    creatorHandle?: string;
    auth: AuthProvider | null;
    uploader: AudioUploader | null;
    authGate: DotsAuthGate | null;
    voxPopApiBaseUrl?: string;
    hostAppBaseUrl?: string;
    setPhase: (phase: ReplyPhase) => void;
    setError: (message: string | null) => void;
    setNotice: (message: string | null) => void;
}

/**
 * Owns the ReplyDot accept/submit state machine:
 * - Embed path: anonymous upload to `/api/v1/audio/upload-pending` + top-frame redirect.
 * - On-domain path: optional OTP auth gate → direct upload → BFF reply creation → merge handoff.
 */
export function useReplyDotSubmission({
    promptId,
    audioBlob,
    isEmbed,
    creatorHandle,
    auth,
    uploader,
    authGate,
    voxPopApiBaseUrl,
    hostAppBaseUrl,
    setPhase,
    setError,
    setNotice,
}: UseReplyDotSubmissionOptions) {
    // On-domain path needs all three injected adapters. Embed path needs
    // none — the embed POSTs anonymously to /audio/upload-pending and
    // hands off to the host domain via a top-frame redirect.
    const didAuthThisSession = useRef(false);

    const needsAuth = useCallback((): boolean => {
        // Embed never auths in the iframe — it uploads anonymously and
        // hands off to the public prompt page, where OTP happens.
        if (isEmbed) return false;
        const user = auth?.user;
        return !user || !user.phoneNumber;
    }, [auth, isEmbed]);

    // ─── Embed path: anonymous upload + top-frame redirect ──────────────────
    //
    // Record → accept → POST to /audio/upload-pending (anonymous, rate-limited)
    // → top frame navigates to {hostAppBaseUrl}/@handle/promptId?pending=xxx, where
    // OTP + reply submission happen on our origin. No popup, no postMessage,
    // no cross-origin auth state.
    const submitPendingEmbed = useCallback(async () => {
        if (!audioBlob) return;
        if (!creatorHandle) {
            setError('Cannot continue from this embed — missing creator handle.');
            setPhase('review');
            return;
        }
        if (!voxPopApiBaseUrl || !hostAppBaseUrl) {
            // Programming error — embed mode was triggered but the caller
            // forgot to pass the URLs. Surface explicitly rather than
            // letting `fetch(undefined)` crash with a confusing TypeError.
            setError('Embed flow requires voxPopApiBaseUrl + hostAppBaseUrl props.');
            setPhase('review');
            return;
        }

        setPhase('sending');
        setError(null);
        setNotice(null);

        try {
            const formData = new FormData();
            formData.append('file', audioBlob, 'reply.webm');
            formData.append('promptId', promptId);

            const res = await fetch(`${voxPopApiBaseUrl}/api/v1/audio/upload-pending`, {
                method: 'POST',
                body: formData,
            });

            if (!res.ok) {
                // Unwrap the error envelope `{ success: false, error: { message } }`.
                // Reading `body.message` (the old code) always missed — the
                // message is nested under `error` — so every real failure
                // (rate-limit, prompt-not-live, storage) collapsed into the
                // generic "Upload failed". Surface the actual reason, and fall
                // back to the status code so it's never fully opaque.
                // A 404 is the one answer a visitor can act on differently:
                // the prompt is gone (archived or taken down since this page
                // loaded) and no retry will help. The server says "Prompt not
                // found", which reads as a bug to someone who was just looking
                // at the prompt, so say what it means instead.
                if (res.status === 404) throw new Error(PROMPT_CLOSED_MESSAGE);
                const body = await res.json().catch(() => ({}) as Record<string, unknown>);
                const serverMessage =
                    (body as { error?: { message?: string }; message?: string })?.error?.message ||
                    (body as { message?: string })?.message;
                throw new Error(serverMessage || `Upload failed (${res.status})`);
            }

            // POST /audio/upload-pending returns `{ success: true, data: { pendingId } }`
            // post envelope-Phase-2. Manual unwrap since this uses raw fetch
            // (anonymous + FormData; can't use authenticatedApi).
            const body = (await res.json()) as { success?: boolean; data?: { pendingId?: string } };
            const pendingId = body?.data?.pendingId;
            if (!pendingId) throw new Error('Upload response missing pendingId');
            // URL-encode every interpolated path segment defensively. Handles
            // are validated to `[a-z0-9_]+` and Firestore doc IDs are URL-safe
            // by convention, so this is belt-and-suspenders — but a future
            // change to either validation set wouldn't silently break the
            // redirect.
            const target = `${hostAppBaseUrl}/@${encodeURIComponent(creatorHandle)}/${encodeURIComponent(promptId)}?pending=${encodeURIComponent(pendingId)}`;

            // Navigate the top frame. In cross-origin iframes we need a user
            // gesture (which we have — the accept tap). `_top` is honoured by
            // every browser we care about; `allow-top-navigation-by-user-activation`
            // covers sandboxed iframes.
            try {
                window.top!.location.href = target;
            } catch {
                window.open(target, '_top');
            }
        } catch (err: unknown) {
            console.error('Error uploading pending reply:', err);
            setError((err as Error).message || 'Failed to send reply.');
            setPhase('review');
        }
    }, [audioBlob, creatorHandle, promptId, voxPopApiBaseUrl, hostAppBaseUrl, setError, setNotice, setPhase]);

    // ─── On-site path: existing direct-upload + authenticated reply ─────────
    //
    // A past bug: "authenticated reply on public pages — button just doesn't
    // respond." Root cause:
    // every early-return below pre-fix either silently returned OR awaited
    // `getToken(true)` BEFORE flipping to the `sending` phase, leaving the
    // user staring at the same `review` UI with no feedback for 1–3 seconds
    // (or forever, on the silent paths). This rewrite flips `sending`
    // IMMEDIATELY so the user gets the spinner the instant they tap Send,
    // and converts every silent-return path into a visible error string.
    const submitReply = useCallback(async () => {
        if (!audioBlob) {
            // Audio was somehow cleared between record and submit — rare,
            // but if it happens, surface the state instead of doing
            // nothing. Pre-fix this was a silent `return` and the user
            // saw no response to their tap (Bug 2 root cause #1).
            setError('Recording lost. Please record again.');
            setPhase('review');
            return;
        }
        if (!auth || !uploader || !authGate) {
            // Programming error — on-domain submit was triggered without
            // the required adapters. Embed mode never reaches here
            // (handleAccept short-circuits via submitPendingEmbed).
            setError('On-domain submit requires auth + uploader adapters.');
            setPhase('review');
            return;
        }

        // Flip to `sending` BEFORE the token round-trip so the user sees
        // the spinner immediately, not after 1–3s of perceived dead air.
        // If anything below fails we revert to `review` with the error.
        setPhase('sending');
        setError(null);
        setNotice(null);
        authGate.dismissAuth();

        // Token retrieval — `forceRefresh: false` (the default). The auth
        // adapter refreshes the cached session token before it expires,
        // so for any user on the page less than ~55 minutes the cached
        // token is valid. The 401-retry path in `authenticatedApi` is the
        // only legitimate force-refresh case; paying it on every submit
        // adds 200ms–3s of perceived latency for no benefit. Originally
        // written as `getToken(true)` on the assumption that "a write is
        // worth the round-trip"; review pushed back on that.
        //
        // The `.catch()` is still here because `getToken()` can throw
        // on a transient refresh failure (rare for cached tokens, but
        // possible during refresh-window contention). Converting the
        // throw to `null` keeps the error path in the value position
        // (consistent with the rest of the flow).
        const token = await auth.authenticatedApi.getToken(false).catch((err) => {
            console.error('Token retrieval failed:', err);
            return null;
        });
        if (!token) {
            // "Refresh the page" rather than "sign in again" — `auth.user`
            // is likely still populated in React state, so `needsAuth()`
            // would return false on the next tap and we'd loop right back
            // here. A page refresh forces a re-hydration that re-evaluates
            // sign-in state. Step 5 of the auth-hardening migration will
            // make this surface a proper "sign out then sign in" recovery;
            // for now, the explicit refresh instruction unblocks the user.
            setError('Session expired. Please refresh the page and sign in again.');
            setPhase('review');
            return;
        }

        try {
            const currentUser = auth.authService?.currentUser;
            if (!currentUser) throw new Error('Session lost during submit. Please sign in again.');
            const storagePath = uploader.getReplyStoragePath(promptId, currentUser.uid);
            const result = await uploader.uploadAudio(audioBlob, storagePath);

            if (auth.submitReply) {
                // Stream 4: the app routes this to the Vox Pop BFF (→ Antiphony
                // reply-post). brand-ui stays protocol-agnostic — the app owns
                // the parentPostId + audio-embed shaping, and `audioRef` rides
                // through untouched (we don't know or care that it's a BlobRef).
                await auth.submitReply({
                    promptId,
                    audioUrl: result.url,
                    audioRef: result.audioRef,
                    audioBlob,
                });
            } else {
                await auth.authenticatedApi.postData('/replies', {
                    promptId,
                    audioUrl: result.url,
                    isNew: true,
                });
            }

            setPhase('success');
            authGate.setMergeState({ phase: 'merging', isNewUser: didAuthThisSession.current });
        } catch (err: unknown) {
            console.error('Error sending reply:', err);
            setError((err as Error).message || 'Failed to send reply.');
            setPhase('review');
        }
    }, [audioBlob, auth, uploader, authGate, promptId, setError, setNotice, setPhase]);

    // Keep a ref to the latest submitReply so the requestAuth callback
    // always invokes the current version (avoids stale closure).
    const submitReplyRef = useRef(submitReply);
    submitReplyRef.current = submitReply;

    const handleAccept = useCallback(async () => {
        if (!audioBlob) {
            // See submitReply for why this used to be a silent `return`.
            setError('Recording lost. Please record again.');
            setPhase('review');
            return;
        }

        // Embed: hand off to the prompt page via the pending-upload flow.
        if (isEmbed) {
            await submitPendingEmbed();
            return;
        }

        if (needsAuth()) {
            if (!authGate) {
                // Programming error — on-domain mode requires the auth
                // gate. Without it, we can't open the OTP sheet.
                setError('Auth gate is required for the on-domain path.');
                return;
            }
            setPhase('authenticating');
            didAuthThisSession.current = true;
            authGate.requestAuth(
                () => submitReplyRef.current(),
                () => {
                    setPhase('review');
                    authGate.dismissAuth();
                },
                { audioBlob },
            );
            return;
        }

        await submitReply();
    }, [audioBlob, isEmbed, submitPendingEmbed, needsAuth, authGate, submitReply, setError, setPhase]);

    return { handleAccept };
}
