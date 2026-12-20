'use client';

import React, { useCallback, useContext, useEffect, useState } from 'react';
import type { PromptBlueskyPost, PromptView } from 'shared/types/views';
import { ExternalLink, Loader2, Send, Trash2 } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Textarea } from '@vox-pop/ui/components/ui/textarea';
import { Label } from '@vox-pop/ui/components/ui/label';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { QueryClientContext } from '@tanstack/react-query';
import {
    MAX_POST_GRAPHEMES,
    bskyPostWebUrl,
    graphemeLength,
} from '@/lib/atproto/posting-scope';
import { shareVideoFormat, type ShareVideoFormatId } from '@/lib/share-video/format';
import { promptPublicUrl } from '@/lib/prompt-share';
import { segmentsToWebVtt, shareVideoAltText } from '@/lib/share-video/share-text';

export interface RenderedShareVideo {
    file: File;
    format: ShareVideoFormatId;
}

interface AtmospherePostSectionProps {
    prompt: PromptView;
    renderedVideo: RenderedShareVideo | null;
}

interface PostingStatus {
    connected: boolean;
    did: string | null;
    handle: string | null;
}

/**
 * "Post to the Atmosphere" — P1 of `specs/future/bluesky-posting.md`.
 *
 * Shown only for personal prompts owned by the viewer (org prompts are out of
 * scope until orgs have their own DIDs/connections, § 5). Uses the label
 * "Post to the Atmosphere" so accounts on non-Bluesky PDSes are first-class.
 */
export function AtmospherePostSection({ prompt, renderedVideo }: AtmospherePostSectionProps) {
    const authenticatedApi = useAuthenticatedApi();
    const queryClient = useContext(QueryClientContext);

    const [postOverride, setPostOverride] = useState<{
        promptId: string;
        value: PromptBlueskyPost | undefined;
    } | null>(null);
    const blueskyPost =
        postOverride?.promptId === prompt.record.id ? postOverride.value : prompt.blueskyPost;
    const setBlueskyPost = useCallback(
        (value: PromptBlueskyPost | undefined) => {
            setPostOverride({ promptId: prompt.record.id, value });
        },
        [prompt.record.id],
    );

    const [status, setStatus] = useState<PostingStatus | null>(null);
    const [statusError, setStatusError] = useState<string | null>(null);
    const [busy, setBusy] = useState<'connect' | 'post' | 'remove' | 'toggle' | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [postedUrl, setPostedUrl] = useState<string | null>(null);

    const url = promptPublicUrl(prompt);
    const defaultText = `${prompt.record.title}\n\nReply with your voice: ${url}`;
    const [textOverride, setTextOverride] = useState<{
        promptId: string;
        value: string;
    } | null>(null);
    const text = textOverride?.promptId === prompt.record.id ? textOverride.value : defaultText;
    const setText = useCallback(
        (value: string) => {
            setTextOverride({ promptId: prompt.record.id, value });
        },
        [prompt.record.id],
    );

    const isOrgPrompt = Boolean(prompt.record.orgId || prompt.organization);

    useEffect(() => {
        if (isOrgPrompt) return;
        let live = true;
        Promise.resolve()
            .then(() => authenticatedApi.getData<PostingStatus>('/atproto/posting/status'))
            .then((data) => {
                if (live && data) setStatus(data);
            })
            .catch(() => {
                if (live) setStatusError('Could not check posting connection.');
            });
        return () => {
            live = false;
        };
    }, [authenticatedApi, isOrgPrompt]);

    const invalidatePrompts = useCallback(() => {
        if (queryClient) void queryClient.invalidateQueries({ queryKey: ['prompts'] });
    }, [queryClient]);

    const handleConnect = useCallback(async () => {
        setBusy('connect');
        setActionError(null);
        try {
            const returnTo = `${window.location.pathname}${window.location.search}`;
            const data = await authenticatedApi.post<{ url: string }>(
                '/atproto/posting/connect',
                { returnTo },
            );
            if (data?.url) {
                window.location.assign(data.url);
                return;
            }
            setActionError('Could not start connection. Please try again.');
        } catch {
            setActionError('Could not start connection. Please try again.');
        } finally {
            setBusy(null);
        }
    }, [authenticatedApi]);

    const handlePost = useCallback(async () => {
        if (!renderedVideo) return;
        setBusy('post');
        setActionError(null);
        try {
            const fmt = shareVideoFormat(renderedVideo.format);
            const form = new FormData();
            form.append('video', renderedVideo.file);
            form.append('text', text.trim());
            form.append('title', prompt.record.title);
            form.append('link', url);
            form.append('width', String(fmt.width));
            form.append('height', String(fmt.height));
            const alt = shareVideoAltText(prompt.record.title, prompt.transcription);
            if (alt) form.append('alt', alt);
            if (prompt.transcriptSegments && prompt.transcriptSegments.length > 0) {
                form.append('captions', segmentsToWebVtt(prompt.transcriptSegments));
            }

            const res = await fetch(
                `/api/v1/atproto/posting/prompts/${encodeURIComponent(prompt.record.id)}`,
                {
                    method: 'POST',
                    body: form,
                    credentials: 'include',
                },
            );
            const json = (await res.json().catch(() => null)) as {
                success?: boolean;
                data?: PromptBlueskyPost & { webUrl?: string };
                error?: { message?: string; code?: string };
            } | null;

            if (!res.ok || !json?.success || !json.data) {
                if (json?.error?.code === 'POSTING_NOT_CONNECTED') {
                    setStatus((prev) => (prev ? { ...prev, connected: false } : null));
                }
                setActionError(json?.error?.message ?? 'Could not post to the Atmosphere.');
                return;
            }

            setBlueskyPost({
                postUri: json.data.postUri,
                postCid: json.data.postCid,
                replyUri: json.data.replyUri,
                replyCid: json.data.replyCid,
                did: json.data.did,
                postedAt: json.data.postedAt,
                showReplies: json.data.showReplies,
            });
            setPostedUrl(json.data.webUrl ?? null);
            invalidatePrompts();
        } catch {
            setActionError('Could not post to the Atmosphere. Please try again.');
        } finally {
            setBusy(null);
        }
    }, [renderedVideo, text, prompt, url, invalidatePrompts, setBlueskyPost]);

    const handleRemove = useCallback(async () => {
        setBusy('remove');
        setActionError(null);
        try {
            const res = await fetch(
                `/api/v1/atproto/posting/prompts/${encodeURIComponent(prompt.record.id)}`,
                {
                    method: 'DELETE',
                    credentials: 'include',
                },
            );
            const json = (await res.json().catch(() => null)) as {
                success?: boolean;
                error?: { message?: string; code?: string };
            } | null;
            if (!res.ok || !json?.success) {
                if (json?.error?.code === 'POSTING_NOT_CONNECTED') {
                    setStatus((prev) => (prev ? { ...prev, connected: false } : null));
                }
                setActionError(json?.error?.message ?? 'Could not remove from the Atmosphere.');
                return;
            }
            setBlueskyPost(undefined);
            setPostedUrl(null);
            invalidatePrompts();
        } catch {
            setActionError('Could not remove from the Atmosphere.');
        } finally {
            setBusy(null);
        }
    }, [prompt.record.id, invalidatePrompts, setBlueskyPost]);

    const handleToggleReplies = useCallback(
        async (next: boolean) => {
            setBusy('toggle');
            setActionError(null);
            try {
                const updated = await authenticatedApi.patch<PromptBlueskyPost>(
                    `/prompts/${encodeURIComponent(prompt.record.id)}/bluesky-post`,
                    { showReplies: next },
                );
                setBlueskyPost(updated ?? (blueskyPost ? { ...blueskyPost, showReplies: next } : undefined));
                invalidatePrompts();
            } catch {
                setActionError('Could not update reply display setting.');
            } finally {
                setBusy(null);
            }
        },
        [authenticatedApi, prompt.record.id, blueskyPost, invalidatePrompts, setBlueskyPost],
    );

    if (isOrgPrompt) return null;

    const remaining = MAX_POST_GRAPHEMES - graphemeLength(text);
    const overLimit = remaining < 0;

    return (
        <div
            className="space-y-3 border-t border-border pt-4"
            data-testid="atmosphere-post-section"
        >
            <p className="text-sm font-medium leading-none">Post to the Atmosphere</p>

            {blueskyPost ? (
                <div className="space-y-3" data-testid="atmosphere-post-published">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span className="text-muted-foreground">Posted to your AT Protocol account.</span>
                        <a
                            href={
                                postedUrl ??
                                bskyPostWebUrl(
                                    prompt.author?.handle || blueskyPost.did,
                                    blueskyPost.postUri,
                                )
                            }
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-primary underline underline-offset-4"
                            data-testid="atmosphere-post-link"
                        >
                            View on Bluesky
                            <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                    </div>

                    <label className="flex items-center gap-2 text-sm">
                        <input
                            type="checkbox"
                            checked={blueskyPost.showReplies}
                            disabled={busy === 'toggle'}
                            onChange={(e) => handleToggleReplies(e.target.checked)}
                            className="h-4 w-4 rounded border-input accent-primary"
                            data-testid="atmosphere-show-replies-toggle"
                        />
                        Show Bluesky replies on prompt page
                    </label>

                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={handleRemove}
                        disabled={busy !== null}
                        data-testid="atmosphere-post-remove"
                    >
                        {busy === 'remove' ? (
                            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        ) : (
                            <Trash2 className="h-4 w-4 mr-2" />
                        )}
                        Remove from the Atmosphere
                    </Button>
                </div>
            ) : !renderedVideo ? (
                <p className="text-xs text-muted-foreground">
                    Generate the square or vertical video above to post it straight to the
                    Atmosphere.
                </p>
            ) : statusError ? (
                <p className="text-xs text-muted-foreground">{statusError}</p>
            ) : status === null ? (
                <p className="text-xs text-muted-foreground">Checking connection…</p>
            ) : !status.connected ? (
                <div className="space-y-2">
                    <p className="text-xs text-muted-foreground">
                        Connect posting once to publish this video from your own account (posts and
                        video blobs only).
                    </p>
                    <Button
                        type="button"
                        variant="secondary"
                        onClick={handleConnect}
                        disabled={busy !== null || !status.did}
                        data-testid="atmosphere-post-connect"
                    >
                        {busy === 'connect' && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                        Connect to post to the Atmosphere
                    </Button>
                </div>
            ) : (
                <div className="space-y-2">
                    <div className="space-y-1">
                        <div className="flex items-center justify-between">
                            <Label htmlFor={`atmosphere-text-${prompt.record.id}`}>Post text</Label>
                            <span
                                className={`text-xs ${overLimit ? 'text-destructive' : 'text-muted-foreground'}`}
                                data-testid="atmosphere-post-counter"
                            >
                                {remaining} left
                            </span>
                        </div>
                        <Textarea
                            id={`atmosphere-text-${prompt.record.id}`}
                            value={text}
                            onChange={(e) => setText(e.target.value)}
                            rows={3}
                            disabled={busy !== null}
                            data-testid="atmosphere-post-text"
                        />
                    </div>
                    <Button
                        type="button"
                        onClick={handlePost}
                        disabled={busy !== null || overLimit || !text.trim()}
                        data-testid="atmosphere-post-submit"
                    >
                        {busy === 'post' ? (
                            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        ) : (
                            <Send className="h-4 w-4 mr-2" />
                        )}
                        Post to the Atmosphere
                    </Button>
                </div>
            )}

            {actionError && (
                <p className="text-sm text-destructive" role="alert" data-testid="atmosphere-post-error">
                    {actionError}
                </p>
            )}
        </div>
    );
}
