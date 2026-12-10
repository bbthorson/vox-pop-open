import { useCallback, useEffect, useRef, useState } from 'react';
import { MotionConfig } from 'framer-motion';
import { Loader2, Trash2 } from 'lucide-react';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { setAudioSessionType } from '@vox-pop/brand-ui/audio-session';
import { Button } from '@vox-pop/ui/components/ui/button';
import ErrorBoundary from '@vox-pop/ui/components/ui/error-boundary';
import { MetaLabel } from '@vox-pop/ui/components/ui/meta-label';
import { Notice } from '@vox-pop/ui/components/ui/notice';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import AuthenticatedProviders from '@/components/layout/AuthenticatedProviders';
import { AuthGate } from './AuthGate';

/**
 * The listener's account page (`/account`): the replies they've recorded, each
 * with a control to delete it (`specs/drafts/partner-readiness.md` § 2.4).
 *
 * Listeners have no other account surface. They sign in here the way they did
 * to reply, with a phone OTP (`AuthGate`), and the page lists what that phone's
 * account recorded through `GET /replies/mine`. Deleting calls
 * `DELETE /replies/{id}`, which removes the recording on Antiphony and the
 * app state about it. Erasing a whole account stays a request by email
 * (decision 3), so the page says how.
 *
 * `AuthenticatedProviders` is mounted inside the island for the reason given
 * in that component: an Astro island is its own React root.
 */

/** `GET /replies/mine` item. Mirrors the BFF's `MyReply` schema. */
interface MyReply {
    postId: string;
    promptId: string;
    createdAt: string;
    durationMs?: number;
    audioUrl?: string;
}

export function MyReplies() {
    return (
        <ErrorBoundary>
            <MotionConfig reducedMotion="user">
                <AuthenticatedProviders>
                    <MyRepliesContent />
                </AuthenticatedProviders>
            </MotionConfig>
        </ErrorBoundary>
    );
}

function MyRepliesContent() {
    const authState = useAuthState();

    if (authState.status === 'hydrating') {
        return (
            <div role="status" className="flex justify-center">
                <Loader2 className="h-5 w-5 animate-spin text-ink-muted" aria-label="Loading" />
            </div>
        );
    }
    if (authState.status !== 'signed-in') {
        return (
            <div className="flex flex-col items-center gap-6">
                <p className="text-center text-ink-muted">
                    Sign in with the phone number you replied from to see your replies.
                </p>
                {/* The gate re-renders this page through the auth state, so
                    there is nothing to do once it completes. */}
                <AuthGate onAuthenticated={() => undefined} />
            </div>
        );
    }
    return <ReplyList />;
}

type LoadState = { phase: 'loading' } | { phase: 'error' } | { phase: 'ready'; items: MyReply[]; nextCursor: string | null };

function ReplyList() {
    const api = useAuthenticatedApi();
    const [state, setState] = useState<LoadState>({ phase: 'loading' });
    const [loadingMore, setLoadingMore] = useState(false);
    const [statusMessage, setStatusMessage] = useState('');
    const listContainerRef = useRef<HTMLDivElement>(null);

    const load = useCallback(
        async (cursor?: string) => {
            const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
            return api.getData<{ items: MyReply[]; nextCursor: string | null }>(`/replies/mine${qs}`);
        },
        [api],
    );

    useEffect(() => {
        let cancelled = false;
        load()
            .then((page) => !cancelled && setState({ phase: 'ready', ...page }))
            .catch(() => !cancelled && setState({ phase: 'error' }));
        return () => {
            cancelled = true;
        };
    }, [load]);

    const loadMore = async () => {
        if (state.phase !== 'ready' || !state.nextCursor) return;
        setLoadingMore(true);
        try {
            const page = await load(state.nextCursor);
            setState({ phase: 'ready', items: [...state.items, ...page.items], nextCursor: page.nextCursor });
        } catch {
            setState({ phase: 'error' });
        } finally {
            setLoadingMore(false);
        }
    };

    const removeItem = (postId: string) => {
        setState((s) => (s.phase === 'ready' ? { ...s, items: s.items.filter((r) => r.postId !== postId) } : s));
        setStatusMessage('Reply deleted.');
        listContainerRef.current?.focus();
    };

    return (
        <div ref={listContainerRef} tabIndex={-1} className="flex w-full flex-col gap-8 outline-hidden">
            <p role="status" aria-live="polite" className="sr-only">
                {statusMessage}
            </p>
            {state.phase === 'loading' && (
                <div role="status" className="flex justify-center">
                    <Loader2 className="h-5 w-5 animate-spin text-ink-muted" aria-label="Loading your replies" />
                </div>
            )}
            {state.phase === 'error' && (
                <Notice tone="destructive">We couldn&apos;t load your replies. Refresh the page to try again.</Notice>
            )}
            {state.phase === 'ready' && state.items.length === 0 && (
                <p className="text-center text-ink-muted">You haven&apos;t sent any replies from this number.</p>
            )}
            {state.phase === 'ready' && state.items.length > 0 && (
                <ul className="flex flex-col divide-y divide-rule/60 border-y border-rule/60">
                    {state.items.map((reply) => (
                        <ReplyRow key={reply.postId} reply={reply} onDeleted={() => removeItem(reply.postId)} />
                    ))}
                </ul>
            )}
            {state.phase === 'ready' && state.nextCursor && (
                <Button variant="outline" size="sm" className="self-center" disabled={loadingMore} onClick={loadMore}>
                    {loadingMore ? 'Loading…' : 'Show more'}
                </Button>
            )}
            <p className="text-sm text-ink-subtle">
                To erase your whole account and everything in it, email{' '}
                <a href={`mailto:${APP_CONFIG.SUPPORT_EMAIL}`} className="text-primary underline">
                    {APP_CONFIG.SUPPORT_EMAIL}
                </a>
                . See our{' '}
                <a href="/privacy" className="text-primary underline">
                    Privacy Policy
                </a>{' '}
                for what erasing covers.
            </p>
        </div>
    );
}

function formatDuration(ms: number): string {
    const total = Math.round(ms / 1000);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function ReplyRow({ reply, onDeleted }: { reply: MyReply; onDeleted: () => void }) {
    const api = useAuthenticatedApi();
    const [phase, setPhase] = useState<'idle' | 'confirm' | 'deleting' | 'error'>('idle');

    const remove = async () => {
        setPhase('deleting');
        try {
            await api.deleteData(`/replies/${encodeURIComponent(reply.postId)}`);
            onDeleted();
        } catch {
            setPhase('error');
        }
    };

    const recorded = new Date(reply.createdAt).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
    });

    return (
        <li className="flex flex-col gap-3 py-5">
            <div className="flex items-baseline justify-between gap-4">
                <MetaLabel>
                    {recorded}
                    {reply.durationMs !== undefined ? ` · ${formatDuration(reply.durationMs)}` : ''}
                </MetaLabel>
                {phase === 'idle' && (
                    <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Delete reply from ${recorded}`}
                        onClick={() => setPhase('confirm')}
                    >
                        <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                        Delete
                    </Button>
                )}
            </div>
            {reply.audioUrl && (
                <audio
                    controls
                    preload="none"
                    src={reply.audioUrl}
                    onPlay={() => setAudioSessionType('playback')}
                    aria-label={`Reply recorded ${recorded}`}
                    className="w-full"
                >
                    Your browser can&apos;t play this recording.
                </audio>
            )}
            {(phase === 'confirm' || phase === 'deleting' || phase === 'error') && (
                <div className="flex flex-col gap-3 rounded-xl border border-rule/60 bg-surface-sunken p-4">
                    <p className="text-sm text-ink-strong">
                        Delete this reply? The recording and its transcript are erased, and the creator can no longer
                        hear it here. A copy they already downloaded isn&apos;t affected. This can&apos;t be undone.
                    </p>
                    {phase === 'error' && (
                        <p className="text-sm text-destructive" role="alert">
                            Something went wrong and the reply wasn&apos;t deleted. Try again.
                        </p>
                    )}
                    <div className="flex gap-2">
                        <Button variant="destructive" size="sm" disabled={phase === 'deleting'} onClick={remove}>
                            {phase === 'deleting' ? 'Deleting…' : 'Delete reply'}
                        </Button>
                        <Button variant="outline" size="sm" disabled={phase === 'deleting'} onClick={() => setPhase('idle')}>
                            Cancel
                        </Button>
                    </div>
                </div>
            )}
        </li>
    );
}
