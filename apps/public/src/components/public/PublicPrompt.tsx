'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence, MotionConfig } from 'framer-motion';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ProfileViewBasic, PromptView } from 'shared/types/views';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import { Share2 } from 'lucide-react';
import { useAuthAdapter, useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { jsonLd } from '@vox-pop/ui/lib/utils/json-ld';
import { cn } from '@vox-pop/ui/lib/utils';
import { uploadAudioViaBff, uploadAudioViaCore } from '@vox-pop/web-api/upload-audio';
import { isVoxPopBffConfigured } from '@vox-pop/web-api/client';
import type { AudioEmbed } from 'shared/types/audio';
import { BlobRefSchema } from 'shared/types/blob';

import { TwoDotsAuthProvider, useTwoDotsAuth } from './TwoDotsAuthContext';
import { AuthGateSheet } from './AuthGateSheet';
import {
    ListenDot,
    ReplyDot,
    PromptCard,
    MergedDotSuccess,
    DotMark,
    DotPair,
    EmbedPrompt,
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
 * EmbedPublicPrompt — the `?mode=embed` branch. Renders the shared
 * `EmbedPrompt` from `@vox-pop/embed-ui` (the single source of the embed
 * layout, also rendered by the standalone apps/embed bundle), supplying this
 * app's origin for the reply handoff and the BFF's for the pending upload.
 *
 * `audioUrl` needs no resolution: the read path hands back Antiphony's signed
 * playback URL (F7 B — the core-api audio proxy it used to be wrapped in is
 * gone, along with core-api itself).
 *
 * Unlike the full editorial layout, the embed is anonymous-only: no share
 * button, no AuthGateSheet, no merged-dot success — auth and sharing happen on
 * voxpop.com after `submitPendingEmbed` redirects the top frame.
 */
function EmbedPublicPrompt({ user, prompt }: { user: ProfileViewBasic; prompt: PromptView }) {
    return (
        <EmbedPrompt
            promptId={prompt.record.id}
            title={prompt.record.title}
            description={prompt.record.description}
            audioUrl={prompt.record.audioUrl || undefined}
            waveformPeaks={prompt.record.waveformPeaks}
            handle={user.handle || undefined}
            displayName={user.displayName || undefined}
            // The pending upload is a BFF route — this app has no
            // `/api/v1/audio/upload-pending` of its own to forward to. (It used
            // to pass its own origin here, so the embed-mode upload 404'd.)
            // Empty when the BFF isn't configured; ReplyDot surfaces that as an
            // explicit error rather than fetching a garbage URL.
            voxPopApiBaseUrl={process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL ?? ''}
            hostAppBaseUrl={APP_CONFIG.BASE_URL}
        />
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
            // Stream 4 F3: when the BFF is configured, route the on-domain reply
            // to it (→ Antiphony reply-post) instead of legacy core-api. The
            // `promptId` ReplyDot passes IS the parent post id — under the BFF
            // read path (`VOXPOP_API_BASE_URL`) `prompt.record.id` is already the
            // Antiphony post id (see `antiphony-view-adapter`), so it references a
            // real Antiphony post. Empty `text` = pure-audio reply; the BFF
            // resolves `parentPostId` → the reply StrongRefs. Absent ⇒ legacy.
            submitReply: isVoxPopBffConfigured()
                ? async ({
                      promptId,
                      audioRef,
                  }: {
                      promptId: string;
                      audioRef?: unknown;
                  }) => {
                      // `audioRef` is the BlobRef the BFF upload returned (see
                      // the uploader adapter below), embedded verbatim. Parsed,
                      // not cast — it arrives through embed-ui's `unknown` port.
                      const embed: AudioEmbed = {
                          $type: 'dev.antiphony.embed.audio',
                          audio: BlobRefSchema.parse(audioRef),
                      };
                      await authenticatedApi.voxPop.postData('/replies', {
                          parentPostId: promptId,
                          text: '',
                          embed,
                      });
                  }
                : undefined,
        }),
        [authedUser, authPort, authenticatedApi],
    );
    // On-domain reply upload. Follows the same BFF gate as `submitReply` above —
    // the two must agree, because each backend's audio reference only means
    // something to that backend: the BFF returns an Antiphony BlobRef (CID), and
    // core-api a storage URL. `path` is unused downstream either way, so
    // `getReplyStoragePath` returns ''.
    //
    // By the time ReplyDot calls this, the OTP auth gate has completed, so
    // `authenticatedApi` carries a token.
    const uploaderAdapter = useMemo<AudioUploader>(
        () => ({
            async uploadAudio(blob: Blob) {
                if (isVoxPopBffConfigured()) {
                    const audioRef = await uploadAudioViaBff(
                        blob,
                        authenticatedApi.voxPop.raw,
                        'reply.webm',
                    );
                    return { url: '', path: '', audioRef };
                }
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
                // Follows the same BFF gate as the in-page reply (F7 D pt.2).
                // It must: under the BFF read path `prompt.record.id` is an
                // Antiphony post id, and the pending row was staged against it
                // by the BFF's own upload-pending route — core-api can resolve
                // neither. The BFF resolves the staged audio, uploads it to
                // Antiphony as the now-authenticated user, and builds the embed.
                if (isVoxPopBffConfigured()) {
                    await authenticatedApi.voxPop.postData('/replies', {
                        parentPostId: prompt.record.id,
                        text: '',
                        pendingUploadId: id,
                    });
                } else {
                    await authenticatedApi.postData('/replies', {
                        promptId: prompt.record.id,
                        pendingUploadId: id,
                    });
                }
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
                                                audioUrl={prompt.record.audioUrl}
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
                                    <ReplyDot
                                        promptId={prompt.record.id}
                                        hostName={user.displayName || user.handle || undefined}
                                        auth={authAdapter}
                                        uploader={uploaderAdapter}
                                        authGate={authGateAdapter}
                                        mergeStateSignal={mergeState}
                                        onError={setReplyError}
                                        dotClassName="size-[clamp(10rem,24dvh,15rem)] md:size-[clamp(12rem,22dvmin,18rem)]"
                                        dotLabel="REPLY"
                                        dotLayoutId="reply-dot"
                                    />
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
