'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ProfileView, PromptView } from 'shared/types';
import { APP_CONFIG } from '@/config/app';
import { getAudioProxyUrl } from '@/config/dashboard';
import { Share2 } from 'lucide-react';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';
import { initRecaptchaVerifier, DEFAULT_RECAPTCHA_CONTAINER_ID } from '@/lib/auth/recaptcha-init';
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
    user: ProfileView;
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
            <>
                {ldJson}
                {/* Provider stays even though embed never triggers auth —
                    ReplyDot calls useTwoDotsAuth() unconditionally (React
                    hook rules), so the context must be present even when
                    its state machine stays idle. */}
                <TwoDotsAuthProvider>
                    <EmbedPublicPrompt user={user} prompt={prompt} />
                </TwoDotsAuthProvider>
            </>
        );
    }

    return (
        <>
            {ldJson}
            <TwoDotsAuthProvider>
                <EditorialPublicPrompt user={user} prompt={prompt} />
            </TwoDotsAuthProvider>
        </>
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
 * - Tighter fluid scales — dots use `clamp(6rem, 20vmin, 12rem)` so both
 *   axes of a narrow iframe contribute. Title floor drops to `1rem`
 *   (vs `1.5rem` on the full page) to fit alongside both dots.
 * - No share button, no AuthGateSheet, no reCAPTCHA — auth and the share
 *   affordance live on voxpop.com after the top-frame redirect.
 * - Merged-dot success state omitted — `submitPendingEmbed` always
 *   navigates the top frame before it would render.
 */
function EmbedPublicPrompt({ user, prompt }: { user: ProfileView; prompt: PromptView }) {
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
                            className="size-[clamp(7rem,25vmin,11rem)]"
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
                            className="size-[clamp(7rem,25vmin,11rem)]"
                        >
                            <ReplyDot
                                promptId={prompt.record.id}
                                hostName={user.displayName || user.handle || undefined}
                                creatorHandle={user.handle || undefined}
                                isEmbed
                                coreApiBaseUrl={APP_CONFIG.BASE_URL}
                                hostAppBaseUrl={APP_CONFIG.BASE_URL}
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
            </div>
        </div>
    );
}

// =============================================================================
// Editorial layout (non-embed)
// =============================================================================

function EditorialPublicPrompt({ user, prompt }: { user: ProfileView; prompt: PromptView }) {
    const { auth, authenticatedApi, authService, user: authedUser } = useAuth();
    const {
        mergeState,
        setMergeState,
        resetMerge,
        recaptchaRef,
        setRecaptchaReady,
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
            authService: authService ? { currentUser: authService.currentUser } : null,
            authenticatedApi: {
                getToken: (forceRefresh) => authenticatedApi.getToken(forceRefresh),
                postData: (path, body) => authenticatedApi.postData(path, body),
            },
        }),
        [authedUser, authService, authenticatedApi],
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

    // Eagerly initialize invisible reCAPTCHA so the Google script is
    // ready before the user opens the auth sheet (perf win). The init
    // is async — if the user is fast or comes back from an embed-redirect
    // handoff that opens the sheet immediately, the AuthGate has a
    // matching lazy-init fallback that creates the verifier on-demand
    // (see `initRecaptchaVerifier` in `lib/auth/recaptcha-init.ts`).
    useEffect(() => {
        if (!auth || recaptchaRef.current) return;

        let cancelled = false;
        const init = async () => {
            try {
                const verifier = await initRecaptchaVerifier(auth, DEFAULT_RECAPTCHA_CONTAINER_ID);
                if (cancelled) {
                    try { verifier.clear(); } catch { /* already cleared */ }
                    return;
                }
                recaptchaRef.current = verifier;
                setRecaptchaReady(true);
            } catch (err) {
                console.error('Failed to pre-initialize reCAPTCHA:', err);
                // Don't set recaptchaReady — AuthGate's lazy fallback will
                // try again when the user submits their phone number, and
                // surface a clearer error to the user if that also fails.
            }
        };

        init();

        return () => {
            cancelled = true;
            try { recaptchaRef.current?.clear(); } catch { /* may already be cleared */ }
            recaptchaRef.current = null;
            setRecaptchaReady(false);
        };
    }, [auth, recaptchaRef, setRecaptchaReady]);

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

                            Dot sizing: `dvmin`, not `vmin` — static vmin doesn't
                            retract when iOS Safari's URL bar collapses, so dots
                            overshoot the visible viewport. Mobile floor is 10rem
                            (8rem/128px read cramped in field review); desktop
                            floor bumps to 12rem because horizontal frees vertical
                            space, and cap lifts to 18rem so wide desktops get
                            hero-scale dots. */}
                        <div className="w-full max-w-xl md:max-w-none">
                            <DotPair
                                orientation="responsive"
                                listen={
                                    <DotMark
                                        variant="filled"
                                        tone="primary"
                                        className="size-[clamp(10rem,32dvmin,14rem)] md:size-[clamp(12rem,22dvmin,18rem)]"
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
                                        className="size-[clamp(10rem,32dvmin,14rem)] md:size-[clamp(12rem,22dvmin,18rem)]"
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
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Auth gate bottom sheet — always mounted, opens on reply submission */}
            <AuthGateSheet />
        </div>
    );
}
