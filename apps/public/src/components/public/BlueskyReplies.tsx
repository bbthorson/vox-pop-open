import React from 'react';
import type { BlueskyReplyItem } from '@/lib/bluesky-replies';

interface BlueskyRepliesProps {
    replies: BlueskyReplyItem[];
    threadUrl: string;
}

function formatReplyTime(iso: string): string {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
    });
}

/**
 * Read-only "On Bluesky" section rendered under a prompt page when the creator
 * posted the prompt to the Atmosphere (`specs/future/bluesky-posting.md` § 3.1).
 * Hidden when there are no replies.
 */
export function BlueskyReplies({ replies, threadUrl }: BlueskyRepliesProps) {
    if (replies.length === 0) return null;

    return (
        <section
            aria-labelledby="bluesky-replies-heading"
            className="mx-auto w-full max-w-xl px-5 pb-14 pt-6"
            data-testid="bluesky-replies-section"
        >
            <div className="mb-4 flex items-baseline justify-between gap-3 border-t border-border pt-6">
                <h2
                    id="bluesky-replies-heading"
                    className="text-sm font-medium tracking-wide text-foreground"
                >
                    <a
                        href={threadUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline decoration-border underline-offset-4 hover:decoration-foreground"
                    >
                        On Bluesky
                    </a>
                </h2>
                <a
                    href={threadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-muted-foreground hover:text-foreground"
                >
                    View thread
                </a>
            </div>

            <ul className="space-y-4">
                {replies.map((reply) => {
                    const name = reply.authorDisplayName || `@${reply.authorHandle}`;
                    const timeLabel = formatReplyTime(reply.createdAt);
                    return (
                        <li
                            key={reply.uri}
                            className="rounded-xl border border-border/70 bg-card/60 p-4"
                            data-testid="bluesky-reply-item"
                        >
                            <div className="flex items-start gap-3">
                                {reply.authorAvatar ? (
                                    <img
                                        src={reply.authorAvatar}
                                        alt=""
                                        className="h-9 w-9 shrink-0 rounded-full object-cover"
                                        loading="lazy"
                                    />
                                ) : (
                                    <div
                                        aria-hidden="true"
                                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground"
                                    >
                                        {name.slice(0, 1).toUpperCase()}
                                    </div>
                                )}

                                <div className="min-w-0 flex-1 space-y-1.5">
                                    <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                                        <div className="min-w-0 truncate text-sm">
                                            <span className="font-medium text-foreground">{name}</span>{' '}
                                            <span className="text-muted-foreground">
                                                @{reply.authorHandle}
                                            </span>
                                        </div>
                                        {timeLabel && (
                                            <time
                                                dateTime={reply.createdAt}
                                                className="shrink-0 text-xs text-muted-foreground"
                                            >
                                                {timeLabel}
                                            </time>
                                        )}
                                    </div>

                                    {reply.text && (
                                        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/90">
                                            {reply.text}
                                        </p>
                                    )}

                                    <div className="flex items-center gap-3 pt-1 text-xs text-muted-foreground">
                                        <a
                                            href={reply.webUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="hover:text-foreground hover:underline"
                                        >
                                            Open on Bluesky
                                        </a>
                                        <a
                                            href={reply.webUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="hover:text-foreground hover:underline"
                                        >
                                            Report on Bluesky
                                        </a>
                                    </div>
                                </div>
                            </div>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
