import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence, MotionConfig } from 'framer-motion';
import type { ProfileViewBasic, PromptView } from 'shared/types/views';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { Check, Share2 } from 'lucide-react';
import { cn } from '@vox-pop/ui/lib/utils';
import { MetaLabel } from '@vox-pop/ui/components/ui/meta-label';
import { Notice } from '@vox-pop/ui/components/ui/notice';
import { useAuthAdapter, useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { jsonLd } from '@vox-pop/ui/lib/utils/json-ld';
import { Avatar, AvatarFallback, AvatarImage } from '@vox-pop/ui/components/ui/avatar';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { uploadAudioViaBff } from '@vox-pop/bff-client/upload-audio';
import { ApiError } from '@vox-pop/bff-client/client';
import { useReachBeacon } from '@/lib/reach';
import {
    describeAtprotoError,
    describeAtprotoLinkError,
    finishAtprotoSignIn,
    startAtprotoLink,
    takeAtprotoLinkReturn,
    takeAtprotoReturn,
} from '@/lib/atproto-responder';
import type { AudioEmbed } from 'shared/types/audio';
import { BlobRefSchema } from 'shared/types/blob';
import { REPLY_MAX_DURATION_MS } from 'shared/types/audio-limits';
import { PromptCaptionSlot, usePromptCaptions } from './PromptCaption';

import AuthenticatedProviders from '@/components/layout/AuthenticatedProviders';
import { TwoDotsAuthProvider, useTwoDotsAuth } from './TwoDotsAuthContext';
import { AuthGateSheet } from './AuthGateSheet';
import { ReportPromptDialog } from './ReportPromptDialog';
import ErrorBoundary from '@vox-pop/ui/components/ui/error-boundary';
import {
    AudioDot,
    DOT_SIZE,
    ReplyDot,
    MergedDotSuccess,
    DotPair,
    EditorialDisplay,
    heroSizeFor,
    MotionProviderMax,
    PROMPT_CLOSED_MESSAGE,
    type AuthProvider,
    type AudioUploader,
    type DotsAuthGate,
} from '@vox-pop/brand-ui';

/**
 * `error.code` the BFF puts on the 404 for a pending upload that expired or was
 * staged for another prompt (`apps/vox-pop-api/src/lib/pending-uploads.ts`).
 */
const PENDING_UPLOAD_EXPIRED = 'pending_upload_expired';

/**
 * Did a reply write fail because the prompt is gone (archived, or hidden by an
 * operator since the page loaded)? The BFF answers that with a 404, and the
 * raw "Parent post not found" reads as a bug to someone who was looking at the
 * prompt a moment ago. The embed already says what it means, with the same
 * `PROMPT_CLOSED_MESSAGE`; this brings the page in line.
 *
 * An expired pending upload is the one 404 that is not this.
 */
function isPromptClosed(err: unknown): boolean {
    return err instanceof ApiError && err.status === 404 && err.code !== PENDING_UPLOAD_EXPIRED;
}

/** Re-throw a closed-prompt failure as the message a visitor can act on. */
function rethrowReplyError(err: unknown): never {
    if (isPromptClosed(err)) throw new Error(PROMPT_CLOSED_MESSAGE);
    throw err;
}

interface PublicPromptProps {
    user: ProfileViewBasic;
    prompt: PromptView;
}

/**
 * PublicPrompt — the public prompt page.
 *
 * Renders the editorial register: serif hero, DotPair in stacked arrangement,
 * warm-paper tokens — a full dvh layout with inline share + AuthGateSheet (OTP
 * in a bottom sheet).
 *
 * The off-domain, chrome-less embed lives in the standalone apps/embed bundle
 * (`embed.voxpop.audio`), NOT here — this surface carries the responder session
 * cookie and is locked to `frame-ancestors 'none'` (see middleware.ts). The old
 * in-app `?mode=embed` branch could never be framed by a third party and was
 * removed in Stream 4 F7 I.
 */
export function PublicPrompt({ user, prompt }: PublicPromptProps) {
    // Count this page load as one view of the prompt, once per tab, after the
    // page is idle and actually visible. See `lib/reach.ts` for why the count
    // happens here rather than in the SSR render that already fetches this
    // prompt — short version: the OG card renderer and the oEmbed endpoint make
    // the same fetch, so a social unfurl would count three views and no humans.
    useReachBeacon(prompt.record.id);

    // Structured data for the editorial layout.
    // Use jsonLd() to escape `<` — user-controlled fields (title, description,
    // displayName) could otherwise inject a closing </script> and break out.
    const ldJson = (
        <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{
                __html: jsonLd({
                    '@context': 'https://schema.org',
                    '@type': 'Question',
                    name: prompt.record.title,
                    text: prompt.record.description,
                    dateCreated: prompt.record.createdAt,
                    author: {
                        '@type': 'Person',
                        name: user.displayName || user.handle,
                        url: `${APP_CONFIG.PUBLIC_BASE_URL}/@${user.handle}`,
                    },
                }),
            }}
        />
    );

    return (
        /* MotionProviderMax belongs HERE, not in ClientProviders.
         *
         * `@vox-pop/brand-ui` renders `m.*` (AudioDot, ReplyDot, DotMark),
         * which needs a LazyMotion ancestor. There is one in ClientProviders,
         * but it never reached this tree: every Astro `client:*` directive
         * mounts its OWN React root, and this component is a separate island
         * passed through `<slot />` — React context does not cross that
         * boundary. Without the provider the `m.*` elements mount at their
         * `initial` styles and never animate, so `iconSwap`
         * (`initial: { opacity: 0 }`) left the Play and Mic icons invisible
         * while the circles and their labels — plain elements — rendered fine.
         *
         * MAX because this page passes `layoutId` to AudioDot/ReplyDot and
         * renders MergedDotSuccess, whose success animation is a
         * shared-element handoff. Any other island rendering brand-ui motion
         * primitives needs its own provider for the same reason.
         */
        <ErrorBoundary>
            <MotionProviderMax>
                <MotionConfig reducedMotion="user">
                    {ldJson}
                    {/* AuthenticatedProviders belongs HERE for the same island
                     * reason MotionProviderMax does — see the note above and the
                     * one in AuthenticatedProviders itself. It supplies the HTTP
                     * OTP `AuthPort` that `useAuthAdapter()` (the AuthGate's phone
                     * send/verify) and `useAuthenticatedApi()` (the reply upload)
                     * both read. Without it both silently fall back to the
                     * signed-out stub. */}
                    <AuthenticatedProviders>
                        <TwoDotsAuthProvider>
                            <EditorialPublicPrompt user={user} prompt={prompt} />
                        </TwoDotsAuthProvider>
                    </AuthenticatedProviders>
                </MotionConfig>
            </MotionProviderMax>
        </ErrorBoundary>
    );
}

// =============================================================================
// Editorial layout
// =============================================================================

function EditorialPublicPrompt({ user, prompt }: { user: ProfileViewBasic; prompt: PromptView }) {
    const authPort = useAuthAdapter();
    const authState = useAuthState();
    const authedUser = authState.status === 'signed-in' ? authState.user : null;
    const authenticatedApi = useAuthenticatedApi();
    const {
        mergeState,
        setMergeState,
        resetMerge,
        requestAuth,
        dismissAuth,
    } = useTwoDotsAuth();
    const isMerged = mergeState !== null;
    // Captions from Antiphony's transcript, shown in the description's slot
    // while the prompt plays (`./PromptCaption.tsx`).
    const captions = usePromptCaptions(prompt.transcriptSegments);

    // Adapters for ReplyDot's port interfaces (see `./ports.ts`).
    // ReplyDot used to import these dependencies directly; making them
    // props is preparation for the `packages/brand-ui/` extraction.
    // The standalone embed app will pass `null` for all three (its
    // record→upload flow is fully anonymous + relies on a top-frame
    // redirect to this on-domain handler for OTP).
    //
    // Recreated when any underlying dep identity changes, but stable
    // across re-renders that don't touch those identities — keeps
    // ReplyDot's useCallback deps from thrashing.
    const authAdapter = useMemo<AuthProvider>(
        () => ({
            user: authedUser
                ? { uid: authedUser.uid, phoneNumber: authedUser.phoneNumber ?? undefined }
                : null,
            // `currentUser` is a live getter over the port's synchronous state,
            // not a snapshot — ReplyDot reads it at submit time to get the
            // *current* uid (immune to stale React state), the same liveness
            // the legacy `authService.currentUser` provided. `authPort` is a
            // stable singleton, so the memo identity doesn't churn.
            authService: {
                get currentUser() {
                    const s = authPort.getState();
                    return s.status === 'signed-in' ? { uid: s.user.uid } : null;
                },
            },
            authenticatedApi: {
                getToken: (forceRefresh) => authenticatedApi.getToken(forceRefresh),
                postData: (path, body) => authenticatedApi.postData(path, body),
            },
            // The on-domain reply → an Antiphony reply-post via the BFF. The
            // `promptId` ReplyDot passes IS the parent post id: `prompt.record.id`
            // is an Antiphony post id under the BFF read path (see
            // `antiphony-view-adapter`). Empty `text` = a pure-audio reply; the
            // BFF resolves `parentPostId` into the reply StrongRefs.
            //
            // No longer gated on `isVoxPopBffConfigured()` (F7 H): the BFF is the
            // only backend the client can reach, so the "legacy core-api" arm of
            // that gate was unreachable code.
            submitReply: async ({ promptId, audioRef }: { promptId: string; audioRef?: unknown }) => {
                // `audioRef` is the BlobRef the BFF upload returned (see the
                // uploader adapter below), embedded verbatim. PARSED, not cast —
                // it arrives through brand-ui's protocol-agnostic `unknown` port.
                const embed: AudioEmbed = {
                    $type: 'dev.antiphony.embed.audio',
                    audio: BlobRefSchema.parse(audioRef),
                };
                await authenticatedApi
                    .postData('/replies', {
                        parentPostId: promptId,
                        text: '',
                        embed,
                    })
                    .catch(rethrowReplyError);
            },
        }),
        [authedUser, authPort, authenticatedApi],
    );
    // On-domain reply upload. Antiphony content-addresses the bytes and returns
    // the `BlobRef` that `submitReply` embeds — `url`/`path` are vestigial (the
    // legacy uploader's storage-URL contract), unused downstream, hence ''.
    //
    // By the time ReplyDot calls this, the OTP auth gate has completed, so
    // `authenticatedApi` carries a token.
    const uploaderAdapter = useMemo<AudioUploader>(
        () => ({
            async uploadAudio(blob: Blob) {
                // `parentPostId` stores the audio in the prompt's private reply
                // space, where `submitReply` will place the reply.
                const audioRef = await uploadAudioViaBff(blob, authenticatedApi.raw, 'reply.webm', {
                    parentPostId: prompt.record.id,
                }).catch(rethrowReplyError);
                return { url: '', path: '', audioRef };
            },
            getReplyStoragePath: () => '',
        }),
        [authenticatedApi, prompt.record.id],
    );
    const authGateAdapter = useMemo<DotsAuthGate>(
        () => ({ requestAuth, dismissAuth, setMergeState }),
        [requestAuth, dismissAuth, setMergeState],
    );

    // Embed-redirect handoff: an off-domain iframe uploaded audio and
    // navigated the top frame here with `?pending=<pendingId>`. We auto-open
    const [pendingUploadId, setPendingUploadId] = useState<string | null>(null);

    useEffect(() => {
        if (typeof window !== 'undefined') {
            const params = new URLSearchParams(window.location.search);
            setPendingUploadId(params.get('pending'));
        }
    }, []);
    // `canRetry` is false only for a closed prompt: "record again" is the
    // right advice for an expired recording and the wrong one for that.
    const [pendingError, setPendingError] = useState<{ message: string; canRetry: boolean } | null>(null);
    // In-frame recording / submit errors from ReplyDot. Rendered below the
    // dots (outside the clipped circle), distinct from `pendingError` which
    // covers the embed-redirect handoff failure.
    const [replyError, setReplyError] = useState<string | null>(null);
    // Why the recorder stopped a take on its own (screen locked, mic lost).
    // Not an error — the take is still there to send — so it is not styled
    // as one.
    const [replyNotice, setReplyNotice] = useState<string | null>(null);
    const didTriggerPendingAuth = useRef(false);

    // Return from AT Protocol sign-in (`lib/atproto-responder.ts`). apps/web
    // sends the replier back here with `#atproto_code=` (or `#atproto_error=`)
    // and the staged recording as `?pending=`. The code is redeemed before the
    // pending flow below opens the sheet, so the sheet finds the replier
    // already signed in and asks them only to confirm.
    const [atprotoSettled, setAtprotoSettled] = useState(false);
    const [atprotoError, setAtprotoError] = useState<string | null>(null);
    useEffect(() => {
        const returned = takeAtprotoReturn();
        if (!returned) {
            setAtprotoSettled(true);
            return;
        }
        if ('error' in returned) {
            setAtprotoError(describeAtprotoError(returned.error));
            setAtprotoSettled(true);
            return;
        }
        void finishAtprotoSignIn(returned.code).then((result) => {
            if (!result.ok) setAtprotoError(result.message);
            setAtprotoSettled(true);
        });
    }, []);

    // Return banner from optional post-reply AT Protocol account linking.
    const [atprotoLinkBanner, setAtprotoLinkBanner] = useState<{
        tone: 'primary' | 'destructive';
        message: string;
    } | null>(null);
    useEffect(() => {
        const linkReturned = takeAtprotoLinkReturn();
        if (!linkReturned) return;
        if ('linked' in linkReturned) {
            setAtprotoLinkBanner({
                tone: 'primary',
                message: `Your AT Protocol account (@${linkReturned.linked.replace(/^@/, '')}) is now linked.`,
            });
        } else {
            setAtprotoLinkBanner({
                tone: 'destructive',
                message: describeAtprotoLinkError(linkReturned.error),
            });
        }
    }, []);

    // Optional post-reply link prompt — shown once per phone-only replier.
    const [linkHandle, setLinkHandle] = useState('');
    const [linkDismissed, setLinkDismissed] = useState(false);
    const [linkBusy, setLinkBusy] = useState(false);
    const [linkError, setLinkError] = useState<string | null>(null);
    const linkPromptKey = authedUser?.uid ? `voxpop:atproto-link-prompted:${authedUser.uid}` : null;
    const alreadyPromptedLink = useMemo(() => {
        if (!linkPromptKey || typeof window === 'undefined') return false;
        try {
            return window.localStorage.getItem(linkPromptKey) === '1';
        } catch {
            return false;
        }
    }, [linkPromptKey, linkDismissed]);

    const showAtprotoLinkPrompt =
        Boolean(authedUser?.phoneNumber) &&
        !authedUser?.atprotoHandle &&
        !linkDismissed &&
        !alreadyPromptedLink;

    const markLinkPromptSeen = useCallback(() => {
        if (!linkPromptKey || typeof window === 'undefined') return;
        try {
            window.localStorage.setItem(linkPromptKey, '1');
        } catch {
            // Storage unavailable — fall back to dismissing for this view.
        }
    }, [linkPromptKey]);

    const handleDismissAtprotoLink = useCallback(() => {
        markLinkPromptSeen();
        setLinkDismissed(true);
    }, [markLinkPromptSeen]);

    const handleSubmitAtprotoLink = useCallback(
        async (e: React.FormEvent) => {
            e.preventDefault();
            const cleaned = linkHandle.replace(/^@/, '').trim();
            if (!cleaned) return;
            setLinkError(null);
            setLinkBusy(true);
            try {
                const res = await authenticatedApi.postData<{ ticket: string }>(
                    '/auth/atproto/responder/link-ticket',
                    {},
                );
                markLinkPromptSeen();
                startAtprotoLink(cleaned, res.ticket, `/@${user.handle}/${prompt.record.id}`);
            } catch (err) {
                setLinkError(
                    err instanceof Error && err.message
                        ? err.message
                        : 'Could not start account linking. Please try again.',
                );
                setLinkBusy(false);
            }
        },
        [authenticatedApi, linkHandle, markLinkPromptSeen, prompt.record.id, user.handle],
    );

    const clearPendingParam = useCallback(() => {
        if (typeof window === 'undefined') return;
        const url = new URL(window.location.href);
        url.searchParams.delete('pending');
        window.history.replaceState(null, '', url.toString());
    }, []);

    const submitPendingReply = useCallback(
        async (id: string) => {
            try {
                // The embed-redirect handoff (F7 D pt.2). `prompt.record.id` is an
                // Antiphony post id and the pending row was staged against it by
                // the BFF's own upload-pending route — so the BFF is the only
                // service that can resolve either. It uploads the staged audio to
                // Antiphony AS the now-authenticated user (the first moment an
                // acting actor exists) and builds the embed itself.
                await authenticatedApi.postData('/replies', {
                    parentPostId: prompt.record.id,
                    text: '',
                    pendingUploadId: id,
                });
                clearPendingParam();
                // Treat as a new-user session only if there was no prior
                // authed user on the page — they likely just OTP'd in from
                // the embed-redirect landing.
                setMergeState({
                    phase: 'merging',
                    isNewUser: !authedUser?.phoneNumber,
                });
            } catch (err: unknown) {
                if (isPromptClosed(err)) {
                    setPendingError({ message: PROMPT_CLOSED_MESSAGE, canRetry: false });
                } else if (err instanceof ApiError && err.code === PENDING_UPLOAD_EXPIRED) {
                    // Server prose ("Pending upload not found, expired, or does
                    // not match this prompt") is written for a log.
                    setPendingError({
                        message: 'Your recording expired before it could be sent.',
                        canRetry: true,
                    });
                } else {
                    const msg = err instanceof Error && err.message ? err.message : 'Failed to send reply.';
                    setPendingError({ message: msg, canRetry: true });
                }
                clearPendingParam();
            }
        },
        [authenticatedApi, prompt.record.id, clearPendingParam, setMergeState, authedUser]
    );

    useEffect(() => {
        if (!atprotoSettled || !pendingUploadId || didTriggerPendingAuth.current) return;
        didTriggerPendingAuth.current = true;

        requestAuth(
            // onAuthenticated — submit the pending reply, then trigger merge.
            () => {
                void submitPendingReply(pendingUploadId).then(() => {
                    // Merge-state is set by setMergeState in submitPendingReply
                    // only on success; dismiss the sheet either way.
                    dismissAuth();
                });
            },
            // onCancel — drop the param so refreshing the page doesn't
            // re-open the sheet. The pending upload expires via TTL.
            () => {
                clearPendingParam();
                dismissAuth();
            }
        );
    }, [atprotoSettled, pendingUploadId, requestAuth, dismissAuth, submitPendingReply, clearPendingParam]);

    // No reCAPTCHA warm-up. OTP goes through the BFF (Twilio Verify, #797):
    // the only adapter this app mounts is `HttpOtpAuthAdapter`, which has no
    // script to warm.

    // Canonical URL — derived from config + prompt, not window.location, so
    // query strings (utm params, ?pending=<id>, etc.) don't leak into shares.
    //
    // PUBLIC_BASE_URL, not BASE_URL: this page is served by apps/public, and
    // PUBLIC_BASE_URL is the field that means "the public capture origin"
    // regardless of which app reads it. BASE_URL only happened to be right
    // here only because the old apphosting.prompts.yaml repointed it at this
    // host (App Hosting is retired; do not rely on that coincidence) — and its
    // fallback (`localhost:3000`) is the dashboard's dev port, not ours, so an
    // env-less run emitted share links to the wrong port.
    const promptUrl = `${APP_CONFIG.PUBLIC_BASE_URL}/@${user.handle}/${prompt.record.id}`;

    // Share confirmation for the clipboard fallback. `navigator.share` opens
    // the OS sheet (self-evidently "something happened"); the desktop
    // clipboard path had no feedback at all, so the button read as inert.
    // Rendered on the button itself rather than as a corner toast — the
    // confirmation belongs where the tap landed.
    const [shareState, setShareState] = useState<'idle' | 'copied' | 'error'>('idle');
    const shareResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        return () => {
            if (shareResetRef.current) clearTimeout(shareResetRef.current);
        };
    }, []);

    const flashShareState = useCallback((next: 'copied' | 'error') => {
        setShareState(next);
        if (shareResetRef.current) clearTimeout(shareResetRef.current);
        shareResetRef.current = setTimeout(() => setShareState('idle'), 2400);
    }, []);

    const handleShare = async () => {
        if (typeof navigator === 'undefined') return;

        const shareData = {
            title: prompt.record.title || 'Vox Pop',
            text: 'Listen and respond on Vox Pop',
            url: promptUrl,
        };

        // Older Safari supports navigator.share without navigator.canShare —
        // only gate on canShare when it exists.
        const canUseShare =
            !!navigator.share && (!navigator.canShare || navigator.canShare(shareData));

        if (canUseShare) {
            try {
                await navigator.share(shareData);
                return;
            } catch {
                /* user cancelled — fall through to clipboard */
            }
        }

        try {
            if (!navigator.clipboard) throw new Error('no clipboard');
            await navigator.clipboard.writeText(promptUrl);
            flashShareState('copied');
        } catch {
            // Clipboard unavailable or denied (insecure context, permission
            // policy). Say so rather than leaving the tap silent.
            flashShareState('error');
        }
    };

    return (
        <div className="relative flex flex-col items-center justify-center-safe w-full flex-1 px-6 py-4 md:py-8">
            {/* Share — sits directly under the header's sign-in button.
                Absolute so it doesn't steal vertical space from the dots +
                hero. Hidden in merged state via the conditional below.

                The wrapper repeats the header's `mx-auto w-full
                max-w-editorial px-6` (PublicShell) so the button's right edge
                lands on the same column edge as the sign-in action. Pinning
                the button itself to `right-4` instead tracked the viewport,
                which on wide screens drifted far outside the 72rem column the
                header ends at.

                Absolute children resolve against the padding box of the
                positioned ancestor, so `inset-x-0` spans the full width here
                (through the parent's own px-6) — the same box the header
                centers in. Dot sizing is viewport-derived (`dvh`/`dvmin`), so
                it's unaffected by this column: the wrapper is an overlay and
                never becomes the dots' layout parent.

                pointer-events-none on the full-width wrapper so its empty
                area can't swallow clicks meant for the content beneath; the
                button re-enables them for itself. */}
            {!isMerged && (
                <div className="pointer-events-none absolute inset-x-0 top-2 md:top-4 z-10 mx-auto w-full max-w-editorial px-6 flex justify-end gap-1">
                    {/* Report sits before Share and stays quieter than it:
                        there for the few who need it (`docs/moderation.md`). */}
                    <ReportPromptDialog promptId={prompt.record.id} />
                    <button
                        onClick={handleShare}
                        // min-h-11 (44px): this is a real page action, and at
                        // the old `py-1.5 text-xs` it was a ~28px box holding a
                        // bare 16px icon on mobile.
                        className="pointer-events-auto inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-xs text-ink-muted hover:text-ink-strong hover:bg-surface-sunken/60 transition-colors"
                        aria-label="Share this prompt"
                        data-testid="public-prompt-share-button"
                    >
                        {shareState === 'copied' ? (
                            <Check className="h-4 w-4 text-success" />
                        ) : (
                            <Share2 className="h-4 w-4" />
                        )}
                        {/* The label is `hidden sm:inline` at rest so the icon
                            stands alone on mobile, but the copy/error
                            confirmation must be readable on every width —
                            that's the whole point of it. */}
                        <MetaLabel
                            className={cn(
                                // The button owns the resting color and its hover.
                                'text-current',
                                shareState === 'idle' ? 'hidden sm:inline' : 'inline',
                                shareState === 'copied' && 'text-success',
                                shareState === 'error' && 'text-destructive',
                            )}
                        >
                            {shareState === 'copied'
                                ? 'Link copied'
                                : shareState === 'error'
                                  ? 'Copy failed'
                                  : 'Share'}
                        </MetaLabel>
                    </button>
                </div>
            )}

            {/* Share outcome, announced. (The reply state machine announces
                itself from inside ReplyDot, which owns the phase; the final
                confirmation is on MergedDotSuccess's role="status".) */}
            <p className="sr-only" role="status" aria-live="polite">
                {shareState === 'copied'
                    ? 'Link copied to clipboard.'
                    : shareState === 'error'
                      ? 'Could not copy the link. Copy it from the address bar instead.'
                      : ''}
            </p>

            {/* Pending-upload failure banner — shown if the handoff from the
                embed iframe didn't succeed (expired TTL, mismatched prompt,
                network failure during submit). */}
            {pendingError && (
                <Notice
                    tone="destructive"
                    title="Couldn’t finish your reply."
                    className="mb-6 w-full max-w-prose"
                >
                    {pendingError.message}
                    {pendingError.canRetry && ' Please record again.'}
                </Notice>
            )}

            {atprotoLinkBanner && (
                <Notice
                    tone={atprotoLinkBanner.tone}
                    onDismiss={() => setAtprotoLinkBanner(null)}
                    className="mb-6 w-full max-w-prose"
                    data-testid="atproto-link-banner"
                >
                    {atprotoLinkBanner.message}
                </Notice>
            )}

            {/* `initial={false}`: whatever is here on the first render starts
                in its `animate` state, so the server HTML is visible. Without
                it the idle block below was sent at `opacity:0` and the whole
                hero (title, byline, both dots) stayed blank until this island
                hydrated, which is the largest one on the page. The profile
                page fixed the same thing in its own way; see the note there.
                Later swaps (idle ↔ merged) still animate. */}
            <AnimatePresence mode="popLayout" initial={false}>
                {isMerged ? (
                    <motion.div
                        key="merged"
                        className="flex w-full flex-col items-center justify-center grow"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={{ duration: 0.3 }}
                    >
                        <MergedDotSuccess
                            dotSize={240}
                            isNewUser={mergeState.isNewUser}
                            creatorHandle={user.handle || undefined}
                            creatorDisplayName={user.displayName || undefined}
                            onSendAnother={resetMerge}
                            // Absolute: the profile editor lives on the inbox
                            // origin, not this one. A relative `/settings`
                            // 404s here (see APP_CONFIG.INBOX_BASE_URL).
                            // Deep-links past the settings hub straight to the
                            // profile section — the CTA is "create your
                            // profile", so landing on a section menu adds a hop.
                            createProfileHref={`${APP_CONFIG.INBOX_BASE_URL}/settings/profile`}
                            LinkComponent={({ href, children, className }: { href: string; children?: React.ReactNode; className?: string }) => <a href={href} className={className}>{children}</a>}
                        />
                        {showAtprotoLinkPrompt && (
                            <form
                                onSubmit={handleSubmitAtprotoLink}
                                data-testid="atproto-link-prompt"
                                className="mt-8 w-full max-w-sm rounded-2xl border border-rule/80 bg-surface-raised p-4 text-left"
                            >
                                <p className="text-sm font-medium text-ink-strong">
                                    Add your Bluesky account (optional)
                                </p>
                                <p className="mt-1 text-xs text-ink-muted">
                                    {user.displayName || `@${user.handle}`} will see your handle and
                                    profile in place of your phone number.
                                </p>
                                <div className="mt-3 flex items-center gap-2">
                                    <input
                                        type="text"
                                        inputMode="url"
                                        autoCapitalize="none"
                                        autoCorrect="off"
                                        spellCheck={false}
                                        value={linkHandle}
                                        onChange={(e) => setLinkHandle(e.target.value)}
                                        placeholder="you.bsky.social"
                                        aria-label="Your Bluesky or AT Protocol handle"
                                        disabled={linkBusy}
                                        className="flex-1 min-w-0 rounded-lg border border-rule bg-background px-3 py-2 text-sm text-ink-strong placeholder:text-ink-subtle focus:outline-none focus:ring-2 focus:ring-primary/40"
                                    />
                                    <button
                                        type="submit"
                                        disabled={linkBusy || !linkHandle.trim()}
                                        className="rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                                    >
                                        {linkBusy ? 'Linking…' : 'Link account'}
                                    </button>
                                </div>
                                {linkError && (
                                    <p role="alert" className="mt-2 text-xs text-destructive">
                                        {linkError}
                                    </p>
                                )}
                                <div className="mt-2 flex justify-end">
                                    <button
                                        type="button"
                                        onClick={handleDismissAtprotoLink}
                                        disabled={linkBusy}
                                        className="text-xs text-ink-muted hover:text-ink-strong"
                                    >
                                        Not now
                                    </button>
                                </div>
                            </form>
                        )}
                    </motion.div>
                ) : (
                    <motion.div
                        key="idle"
                        className="w-full max-w-editorial mx-auto flex flex-col items-center"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.3 }}
                    >
                        {/* Dots band — title + lede sit between the two dots,
                            echoing the original Two Dots brand gesture while keeping
                            the editorial typography.

                            Layout: stacked on mobile (narrow width, tall viewport
                            suits a column), side-by-side on md+ (short desktop
                            windows were clipping dots and the horizontal "phone
                            cans across a table" gesture reinforces the brand).

                            Dot sizing: mobile uses `dvh` (height), NOT `dvmin`.
                            On a portrait phone `dvmin` == width, so it can't tell
                            a short phone (iPhone SE, 667px) from a tall one (932px)
                            and a static floor forces the same big dot on both —
                            which clips ~80px off each dot inside the h-dvh shell on
                            short viewports (measured 2026-05-31). `24dvh` instead
                            ties dot size to available height: it floors at 10rem on
                            short phones (matching the original, no clip) and grows
                            toward the 15rem cap on tall phones, filling the space
                            that previously read as cramped. `dvh` (dynamic) also
                            retracts as iOS Safari's URL bar expands. Desktop (md+)
                            keeps `dvmin` — there the layout is horizontal and the
                            short axis IS height. */}
                        <div className="w-full max-w-xl md:max-w-none">
                            <DotPair
                                orientation="responsive"
                                listen={
                                    <AudioDot
                                        className={DOT_SIZE.editorialWide}
                                        label="LISTEN"
                                        layoutId="listen-dot"
                                        audioUrl={prompt.record.audioUrl}
                                        peaks={prompt.record.waveformPeaks}
                                        onProgress={captions.onProgress}
                                        onEnded={captions.onEnded}
                                        fallback={
                                            <div className="text-sm text-ink-muted text-center px-4">
                                                Text-only prompt
                                            </div>
                                        }
                                    />
                                }
                                reply={
                                    <ReplyDot
                                        promptId={prompt.record.id}
                                        hostName={user.displayName || user.handle || undefined}
                                        auth={authAdapter}
                                        uploader={uploaderAdapter}
                                        authGate={authGateAdapter}
                                        mergeStateSignal={mergeState}
                                        onError={setReplyError}
                                        onNotice={setReplyNotice}
                                        dotClassName="size-[clamp(10rem,24dvh,15rem)] md:size-[clamp(12rem,22dvmin,18rem)]"
                                        dotLabel="REPLY"
                                        dotLayoutId="reply-dot"
                                        // Same ceiling the embed and the phone
                                        // line enforce — a responder does not
                                        // know which door they came through.
                                        maxDurationMs={REPLY_MAX_DURATION_MS}
                                    />
                                }
                                between={
                                    <div className="flex flex-col items-center gap-2 py-1">
                                        {/* Creator byline. A visitor arriving from a
                                            shared link previously had no way to tell
                                            whose question this was — the only
                                            attribution was the small centered @handle
                                            up in the header chrome, on the page that
                                            then asks for their phone number.

                                            Deliberately compact (24px avatar, text-xs):
                                            this layout is pinned to one viewport and
                                            competes with two dots plus a footer, so the
                                            byline buys context for ~28px of height. */}
                                        <a
                                            href={`/@${user.handle}`}
                                            className="group inline-flex items-center gap-2 text-ink-muted hover:text-ink-strong transition-colors"
                                        >
                                            <Avatar className="h-6 w-6 border border-rule/60">
                                                <AvatarImage
                                                    src={user.avatarUrl || undefined}
                                                    alt=""
                                                />
                                                <AvatarFallback className="text-2xs font-heading font-bold bg-surface-sunken text-ink-strong">
                                                    {getInitials(user.displayName || user.handle)}
                                                </AvatarFallback>
                                            </Avatar>
                                            <span className="text-xs">
                                                asked by{' '}
                                                <span className="font-medium text-ink-strong">
                                                    {user.displayName || `@${user.handle}`}
                                                </span>
                                            </span>
                                        </a>

                                        {/* `hero`: a lower floor than the default —
                                            on the prompt hero we compete with two dots
                                            plus a footer in 100dvh, so the title has
                                            to yield on short viewports. A long title
                                            steps down again to `heroLong`
                                            (`heroSizeFor`): at `hero` a 70-character
                                            question ran to 4 lines on a phone and
                                            pushed both dots off the screen. */}
                                        <EditorialDisplay as="h1" size={heroSizeFor(prompt.record.title)}>
                                            {prompt.record.title}
                                        </EditorialDisplay>
                                        <PromptCaptionSlot
                                            captions={captions}
                                            description={prompt.record.description}
                                        />
                                    </div>
                                }
                            />
                        </div>
                        {/* Who hears the reply (`specs/organizations.md` § 3).
                            Every member of an org hears its prompts' replies,
                            so a replier is told before they record, not after.
                            A personal prompt needs no line: the byline above
                            already names the one person who hears it. */}
                        {prompt.organization && (
                            <p
                                data-testid="org-reply-line"
                                className="mt-4 text-center text-xs text-ink-muted max-w-prose"
                            >
                                Your reply goes to{' '}
                                <a
                                    href={`/@${prompt.organization.slug}`}
                                    className="font-medium text-ink-strong hover:underline"
                                >
                                    {prompt.organization.name}
                                </a>
                                &rsquo;s team.
                            </p>
                        )}
                        {replyError && (
                            <p
                                role="alert"
                                className="mt-4 text-center text-sm text-destructive max-w-prose"
                            >
                                {replyError}
                            </p>
                        )}
                        {replyNotice && (
                            <p
                                role="status"
                                data-testid="reply-notice"
                                className="mt-4 text-center text-sm text-ink-muted max-w-prose"
                            >
                                {replyNotice}
                            </p>
                        )}
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Auth gate bottom sheet — always mounted, opens on reply submission */}
            <AuthGateSheet
                replyTarget={{
                    promptId: prompt.record.id,
                    creatorHandle: user.handle,
                    creatorName: user.displayName || `@${user.handle}`,
                }}
                notice={atprotoError}
            />
        </div>
    );
}
