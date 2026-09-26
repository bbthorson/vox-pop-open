import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { HidePromptControl } from '@/components/features/admin/HidePromptControl';

/**
 * One prompt, with the takedown control (`specs/admin-dashboard.md` §§ 6.3, 8).
 * Canonical fields come from Antiphony; reply count, status and the hidden flag
 * from our own app state.
 */

export const dynamic = 'force-dynamic';

function when(iso: string | null): string {
    return iso ? new Date(iso).toLocaleString() : '—';
}

export default async function AdminContentDetailPage(props: { params: Promise<{ postId: string }> }) {
    const { postId } = await props.params;
    const item = await serverProxy.admin.getContentItem(postId);
    if (!item) notFound();

    return (
        <div className="space-y-8">
            <div>
                <Link href="/admin/content" className="text-sm text-primary hover:underline">
                    ← Content
                </Link>
                <h1 className="mt-2 font-heading text-xl">
                    {item.title || item.text || 'Untitled prompt'}
                    {item.hidden && (
                        <span className="ml-3 align-middle text-xs uppercase text-destructive">hidden</span>
                    )}
                </h1>
            </div>

            <dl className="grid gap-x-6 gap-y-1.5 rounded-md border border-border bg-card px-4 py-3 text-sm sm:grid-cols-[10rem_1fr]">
                <dt className="text-muted-foreground">Post id</dt>
                <dd>
                    <code className="text-xs">{item.postId}</code>
                </dd>
                <dt className="text-muted-foreground">Creator</dt>
                <dd>
                    <Link
                        href={`/admin/users/${encodeURIComponent(item.authorId)}`}
                        className="text-primary hover:underline"
                    >
                        {item.authorHandle ? `@${item.authorHandle}` : item.authorId}
                    </Link>
                </dd>
                <dt className="text-muted-foreground">Created</dt>
                <dd>{when(item.createdAt)}</dd>
                <dt className="text-muted-foreground">Replies</dt>
                <dd>
                    {item.replyCount} · last {when(item.lastReplyAt)}
                </dd>
                <dt className="text-muted-foreground">Owner status</dt>
                <dd>{item.status === 'archived' ? 'Archived by the creator' : 'Live'}</dd>
                <dt className="text-muted-foreground">Transcription</dt>
                <dd>{item.transcribe ?? '—'}</dd>
            </dl>

            {item.text && item.title && <p className="max-w-2xl text-sm">{item.text}</p>}

            {item.audioUrl && (
                <audio controls preload="none" src={item.audioUrl} className="w-full max-w-xl">
                    <track kind="captions" />
                </audio>
            )}

            {item.transcript && (
                <section className="space-y-2">
                    <h2 className="font-heading text-sm uppercase tracking-wide text-muted-foreground">
                        Transcript
                    </h2>
                    <p className="max-w-2xl whitespace-pre-wrap text-sm">{item.transcript}</p>
                </section>
            )}

            <section className="space-y-2">
                <h2 className="font-heading text-sm uppercase tracking-wide text-muted-foreground">
                    Visibility
                </h2>
                <HidePromptControl postId={item.postId} hidden={item.hidden} />
            </section>
        </div>
    );
}
