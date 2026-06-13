'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence, MotionConfig } from 'framer-motion';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ProfileViewBasic, PromptView } from 'shared/types/views';
import { APP_CONFIG } from '@/config/app';
import { getAudioProxyUrl } from '@/config/dashboard';
import { Share2 } from 'lucide-react';
import { useAuthAdapter, useAuthState } from '@/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@/components/auth/use-authenticated-api';
import { jsonLd } from '@/lib/utils/json-ld';
import { cn } from '@/lib/utils';
import { uploadAudioViaCore } from '@/lib/api/upload-audio';

import { TwoDotsAuthProvider, useTwoDotsAuth } from './TwoDotsAuthContext';
import { AuthGateSheet } from './AuthGateSheet';
import {
    ListenDot,
    ReplyDot,
    PromptCard,
    MergedDotSuccess,
    DotMark,
    DotPair,
    EditorialDisplay,
    EditorialLede,
    EditorialMeta,
    type AuthProvider,
    type AudioUploader,
    type DotsAuthGate,
} from '@vox-pop/embed-ui';

interface PublicPromptProps {
    user: ProfileViewBasic;
    prompt: PromptView;
    mode?: string;
}

/**
 * PublicPrompt — the public prompt page.
 *
 * All interactive surfaces render the editorial register: serif hero,
 * DotPair in stacked arrangement, warm-paper tokens.
 *
 * - Non-embed: full dvh layout with inline share + AuthGateSheet (OTP
 *   in a bottom sheet).
 * - Embed (?mode=embed): trimmed composition for narrow, chrome-less
 *   iframes. Auth and merge-success never fire in-frame — the record →
 *   accept flow POSTs to /api/v1/audio/upload-pending and navigates the top frame
 *   to voxpop.com/@handle/promptId?pending=<id>, where OTP completes on
 *   our origin. See PR #305 + specs/audio-pipeline.md.
 * - Card (?mode=card): static `PromptCard` for OG preview contexts.
 */
export function PublicPrompt({ user, prompt, mode }: PublicPromptProps) {
    const isEmbed = mode === 'embed';
    const isCard = mode === 'card';

    if (isCard) {
        const promptUrl = `${APP_CONFIG.BASE_URL}/@${user.handle}/${prompt.record.id}`;
        return (
            <PromptCard
                title={prompt.record.title}
                description={prompt.record.description}
                authorName={user.displayName || undefined}
                authorHandle={user.handle || undefined}
                authorAvatarUrl={user.avatarUrl || undefined}
                hasAudio={!!prompt.record.audioUrl}
                promptUrl={promptUrl}
                appName={APP_CONFIG.NAME}
            />
        );
    }

    // Structured data shared across embed + editorial layouts.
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
                        url: `${APP_CONFIG.BASE_URL}/@${user.handle}`,
                    },
                }),
            }}
        />
    );

    if (isEmbed) {
        return (
            <MotionConfig reducedMotion="user">
                {ldJson}
                {/* Provider stays even though embed never triggers auth —
                    ReplyDot calls useTwoDotsAuth() unconditionally (React
                    hook rules), so the context must be present even when
                    its state machine stays idle. */}
                <TwoDotsAuthProvider>
                    <EmbedPublicPrompt user={user} prompt={prompt} />
                </TwoDotsAuthProvider>
            </MotionConfig>
        );
    }

    return (
        <MotionConfig reducedMotion="user">
            {ldJson}
            <TwoDotsAuthProvider>
                <EditorialPublicPrompt user={user} prompt={prompt} />
            </TwoDotsAuthProvider>
        </MotionConfig>
    );
}

// =============================================================================
// Embed layout (off-domain iframe)
// =============================================================================

/**
 * EmbedPublicPrompt — editorial composition sized for a chrome-less iframe
 * typically 340–480px wide and 420–600px tall.
 *
 * Notes vs the main editorial layout:
 * - `theme-editorial` applied directly on this container because
 *   `AppLayout`'s embed branch (apps/web/src/components/layout/AppLayout.tsx)
 *   doesn't wrap embed children in the themed Shell. Without this the
 *   editorial tokens (`text-ink-*`, `border-accent-warm`, `shadow-editorial`)
 *   fall back to workspace values.
 * - Fluid dot scale — `clamp(9rem, 32vmin, 13rem)` so both axes of a narrow
 *   iframe contribute. This MUST stay in sync with the standalone embed widget
 *   (apps/embed/src/App.tsx), which renders the same prompt — a mismatch makes
 *   the same prompt look a different size depending on which surface serves the
 *   iframe. Title floor drops to `1rem` (vs `1.5rem` on the full page) to fit
 *   alongside both dots.
 * - No share button, no AuthGateSheet, no reCAPTCHA — auth and the share
 *   affordance live on voxpop.com after the top-frame redirect.
 * - Merged-dot success state omitted — `submitPendingEmbed` always
 *   navigates the top frame before it would render.
 */
function EmbedPublicPrompt({ user, prompt }: { user: ProfileViewBasic; prompt: PromptView }) {
    // Recording / upload errors surface below the dots — ReplyDot lives inside
    // a round `overflow-hidden` DotMark that clips wide captions.
    const [replyError, setReplyError] = useState<string | null>(null);

    return (
        <div
            className={cn(
                'theme-editorial',
                'relative flex flex-col items-center justify-center',
                'w-full h-full bg-background text-foreground',
                'px-4 py-3 overflow-hidden'
            )}
        >
            <div className="w-full max-w-md">
                <DotPair
                    listen={
                        // Embed doesn't render the LISTEN / REPLY labels —
                        // DotMark positions them inside the dot at ~18% from
                        // the edge, which collides with the centered mic /
                        // play content when dots are under ~170px. Filled-
                        // coral vs ring-accent-warm already carries the
                        // meaning at narrow iframe widths.
                        <DotMark
                            variant="filled"
                            tone="primary"
                            className="size-[clamp(9rem,32vmin,13rem)]"
                        >
                            {prompt.record.audioUrl ? (
                                <ListenDot
                                    audioUrl={getAudioProxyUrl(prompt.record.audioUrl)}
                                    peaks={prompt.record.waveformPeaks}
                                />
                            ) : (
                                <div className="text-xs text-ink-muted text-center px-3">
                                    Text-only prompt
                                </div>
                            )}
                        </DotMark>
                    }
                    reply={
                        <DotMark
                            variant="ring"
                            tone="accent-warm"
                            className="size-[clamp(9rem,32vmin,13rem)]"
                        >
                            <ReplyDot
                                promptId={prompt.record.id}
                                hostName={user.displayName || user.handle || undefined}
                                creatorHandle={user.handle || undefined}
                                isEmbed
                                coreApiBaseUrl={APP_CONFIG.BASE_URL}
                                hostAppBaseUrl={APP_CONFIG.BASE_URL}
                                onError={setReplyError}
                            />
                        </DotMark>
                    }
                    between={
                        <div className="flex flex-col items-center gap-1 py-0.5">
                            <EditorialMeta>@{user.handle}</EditorialMeta>
                            {/* Smaller scale than the full page hero — the
                                embed competes with two dots inside a 340–480px
                                iframe, so the 32–44px display clamp would
                                dominate. 16–24px keeps the title readable
                                without eating vertical space. */}
                            <EditorialDisplay
                                as="h1"
                                className="text-[clamp(1rem,3.5vw+0.5rem,1.5rem)] leading-tight"
                            >
                                {prompt.record.title}
                            </EditorialDisplay>
                            {prompt.record.description && (
                                <EditorialLede className="text-xs md:text-sm leading-snug line-clamp-2">
                                    {prompt.record.description}
                                </EditorialLede>
                            )}
                        </div>
                    }
                />
                {replyError && (
                    <p
                        role="alert"
                        className="mt-3 text-center text-sm text-destructive"
                    >
                        {replyError}
                    </p>
                )}
            </div>
        </div>
    );
}

// =============================================================================
// Editorial layout (non-embed)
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

    // Adapters for ReplyDot's port interfaces (see `./ports.ts`).
    // ReplyDot used to import these dependencies directly; making them
    // props is preparation for the `packages/embed-ui/` extraction.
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
        }),
        [authedUser, authPort, authenticatedApi],
    );
    // On-domain reply upload goes through core-api's authenticated
    // /audio/upload endpoint (Step A of specs/signed-url-migration.md).
    // By the time ReplyDot calls this, the OTP auth gate has completed, so
    // `authenticatedApi` carries a token. The returned URL is path-based
    // (no Firebase download token). `path` in the port return is now
    // server-generated + unused downstream (submitReply reads only `.url`);
    // `getReplyStoragePath` returns '' for the same reason.
    const uploaderAdapter = useMemo<AudioUploader>(
        () => ({
            async uploadAudio(blob: Blob) {
                const url = await uploadAudioViaCore(blob, authenticatedApi.raw, 'reply.webm');
                return { url, path: '' };
            },
            getReplyStoragePath: () => '',
        }),
        [authenticatedApi],
    );
    const authGateAdapter = useMemo<DotsAuthGate>(
        () => ({ requestAuth, dismissAuth, setMergeState }),
        [requestAuth, dismissAuth, setMergeState],
    );

    // Embed-redirect handoff: an off-domain iframe uploaded audio and
    // navigated the top frame here with `?pending=<pendingId>`. We auto-open
    // the auth sheet; when the user completes OTP we submit the reply with
    // `pendingUploadId`, which the server binds to the authenticated uid.
    const searchParams = useSearchParams();
    const pendingUploadId = searchParams.get('pending');
    const [pendingError, setPendingError] = useState<string | null>(null);
    // In-frame recording / submit errors from ReplyDot. Rendered below the
    // dots (outside the clipped circle), distinct from `pendingError` which
    // covers the embed-redirect handoff failure.
    const [replyError, setReplyError] = useState<string | null>(null);
    const didTriggerPendingAuth = useRef(false);

    const clearPendingParam = useCallback(() => {
        if (typeof window === 'undefined') return;
        const url = new URL(window.location.href);
        url.searchParams.delete('pending');
        window.history.replaceState(null, '', url.toString());
    }, []);

    const submitPendingReply = useCallback(
        async (id: string) => {
            try {
                await authenticatedApi.postData('/replies', {
                    promptId: prompt.record.id,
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
                const msg = (err as Error).message || 'Failed to send reply.';
                setPendingError(msg);
                clearPendingParam();
            }
        },
        [authenticatedApi, prompt.record.id, clearPendingParam, setMergeState, authedUser]
    );

    useEffect(() => {
        if (!pendingUploadId || didTriggerPendingAuth.current) return;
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
    }, [pendingUploadId, requestAuth, dismissAuth, submitPendingReply, clearPendingParam]);

    // Eagerly warm the invisible reCAPTCHA so the Google script loads in the
    // background before the user opens the auth sheet (perf win). The auth
    // port owns lazy init + caching, so this is just a fire-and-forget hint:
    // AuthGate calls the same idempotent `getRecaptchaVerifier()` later and
    // reuses whatever this warmed. No ref, no readiness flag, no preload race
    // (the old amplifier of Bug 1) — and errors here are non-fatal because
    // AuthGate re-requests and surfaces a real message if it still fails.
    useEffect(() => {
        void authPort.getRecaptchaVerifier();
    }, [authPort]);

    // Canonical URL — derived from config + prompt, not window.location, so
    // query strings (utm params, ?mode=embed, etc.) don't leak into shares.
    const promptUrl = `${APP_CONFIG.BASE_URL}/@${user.handle}/${prompt.record.id}`;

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
            await navigator.clipboard?.writeText(promptUrl);
        } catch {
            /* ignore */
        }
    };

    return (
        <div className="relative flex flex-col items-center justify-center w-full flex-1 min-h-0 px-6 py-4 md:py-8">
            {/* Share — top-right of the content area. Absolute so it doesn't
                steal vertical space from the dots + hero. Hidden in merged
                state via the conditional below. */}
            {!isMerged && (
                <button
                    onClick={handleShare}
                    className="absolute top-2 right-4 md:top-4 md:right-6 z-10 inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs text-ink-muted hover:text-ink-strong hover:bg-surface-sunken/60 transition-colors"
                    aria-label="Share this prompt"
                    data-testid="public-prompt-share-button"
                >
                    <Share2 className="h-4 w-4" />
                    <span className="hidden sm:inline font-heading uppercase tracking-[0.12em]">
                        Share
                    </span>
                </button>
            )}

            {/* Pending-upload failure banner — shown if the handoff from the
                embed iframe didn't succeed (expired TTL, mismatched prompt,
                network failure during submit). */}
            {pendingError && (
                <div
                    role="alert"
                    className="mb-6 w-full max-w-prose rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
                >
                    <strong className="font-heading font-bold">
                        Couldn&apos;t finish your reply.
                    </strong>{' '}
                    {pendingError} Please record again.
                </div>
            )}

            {/* Invisible reCAPTCHA preload target */}
            <div id="recaptcha-preload" />

            <AnimatePresence mode="popLayout">
                {isMerged ? (
                    <motion.div
                        key="merged"
                        className="flex w-full flex-col items-center justify-center flex-grow"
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
                            LinkComponent={Link}
                        />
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
                                    <DotMark
                                        variant="filled"
                                        tone="primary"
                                        className="size-[clamp(10rem,24dvh,15rem)] md:size-[clamp(12rem,22dvmin,18rem)]"
                                        label="LISTEN"
                                        layoutId="listen-dot"
                                    >
                                        {prompt.record.audioUrl ? (
                                            <ListenDot
                                                audioUrl={getAudioProxyUrl(prompt.record.audioUrl)}
                                                peaks={prompt.record.waveformPeaks}
                                            />
                                        ) : (
                                            <div className="text-sm text-ink-muted text-center px-4">
                                                Text-only prompt
                                            </div>
                                        )}
                                    </DotMark>
                                }
                                reply={
                                    <DotMark
                                        variant="ring"
                                        tone="accent-warm"
                                        className="size-[clamp(10rem,24dvh,15rem)] md:size-[clamp(12rem,22dvmin,18rem)]"
                                        label="REPLY"
                                        layoutId="reply-dot"
                                    >
                                        <ReplyDot
                                            promptId={prompt.record.id}
                                            hostName={user.displayName || user.handle || undefined}
                                            auth={authAdapter}
                                            uploader={uploaderAdapter}
                                            authGate={authGateAdapter}
                                            mergeStateSignal={mergeState}
                                            onError={setReplyError}
                                        />
                                    </DotMark>
                                }
                                between={
                                    <div className="flex flex-col items-center gap-2 py-1">
                                        {/* Override EditorialDisplay's 2rem floor — on
                                            the prompt hero we compete with two dots
                                            plus a footer in 100dvh, so the title has
                                            to yield on short viewports. Keeps the
                                            4vw+1rem fluid midpoint and 2.75rem ceiling. */}
                                        <EditorialDisplay
                                            as="h1"
                                            className="text-[clamp(1.5rem,4vw+1rem,2.75rem)]"
                                        >
                                            {prompt.record.title}
                                        </EditorialDisplay>
                                        {prompt.record.description && (
                                            <EditorialLede>
                                                {prompt.record.description}
                                            </EditorialLede>
                                        )}
                                    </div>
                                }
                            />
                        </div>
                        {replyError && (
                            <p
                                role="alert"
                                className="mt-4 text-center text-sm text-destructive max-w-prose"
                            >
                                {replyError}
                            </p>
                        )}
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Auth gate bottom sheet — always mounted, opens on reply submission */}
            <AuthGateSheet />
        </div>
    );
}
