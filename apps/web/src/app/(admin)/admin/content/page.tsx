import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import type { AdminContentList } from 'shared/api-codecs';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { cn } from '@vox-pop/ui/lib/utils';

/**
 * Content — find a prompt and take it down (`specs/admin-dashboard.md` §§ 6.3, 8).
 *
 * Prompts only: a reply is private to the prompt's owner and never published,
 * so there is no public surface to take one down from.
 *
 * The lists come from app state alone, with no Antiphony read per row, so they
 * show ids and counts rather than titles. The complete, titled list of one
 * creator's prompts is on their Users page; both link to the detail here.
 */

export const dynamic = 'force-dynamic';

const FILTERS: Record<AdminContentList['filter'], { label: string; explain: string }> = {
    hidden: {
        label: 'Hidden',
        explain: 'Prompts an operator has taken down, most recently hidden first.',
    },
    recent: {
        label: 'Recently active',
        explain:
            'Prompts with any recorded activity — a reply, a view, a listen, or an owner archiving it — most recently active first. A prompt with none of those is not listed here; find it on its creator’s Users page or paste its id above.',
    },
};

function when(iso: string | null): string {
    return iso ? new Date(iso).toLocaleString() : '—';
}

function plural(n: number, one: string, many: string): string {
    return `${n} ${n === 1 ? one : many}`;
}

/**
 * One row's activity line. A prompt with no replies is on the "Recently
 * active" list because of a view, a listen or an owner change; showing only
 * "0 replies · last —" made it look listed by mistake. So the line names the
 * reach counts it has, and when the row last changed.
 *
 * Reach counts are advisory (a public beacon feeds them): shown, never acted on.
 */
function activityLine(item: AdminContentList['items'][number]): string {
    const parts = [
        item.replyCount > 0
            ? `${plural(item.replyCount, 'reply', 'replies')}, last ${when(item.lastReplyAt)}`
            : 'No replies',
    ];
    if (item.viewCount != null) parts.push(plural(item.viewCount, 'view', 'views'));
    if (item.listenCount != null) parts.push(plural(item.listenCount, 'listen', 'listens'));
    // Absent from a BFF older than this console; then the line stops at counts.
    if (item.lastActivityAt) parts.push(`active ${when(item.lastActivityAt)}`);
    if (item.status === 'archived') parts.push('archived by owner');
    return parts.join(' · ');
}

export default async function AdminContentPage(props: {
    searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
    const params = await props.searchParams;

    // The "Open" box is a plain GET form, which cannot put its input in the
    // path; this turns `?open=<id>` into the detail URL.
    const open = typeof params?.open === 'string' ? params.open.trim() : '';
    if (open) redirect(`/admin/content/${encodeURIComponent(open)}`);

    const filter: AdminContentList['filter'] = params?.filter === 'recent' ? 'recent' : 'hidden';

    const list = await serverProxy.admin.getContent(filter);
    if (!list) notFound();

    return (
        <div className="space-y-6">
            <h1 className="font-heading text-xl font-semibold">Content</h1>
            <form action="/admin/content" method="get" className="flex max-w-xl gap-2">
                <label htmlFor="post-id" className="sr-only">
                    Prompt id
                </label>
                <input
                    id="post-id"
                    name="open"
                    placeholder="Prompt id"
                    className="h-10 flex-1 rounded-md border border-input bg-background px-3 text-sm"
                />
                <button
                    type="submit"
                    className="h-10 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground"
                >
                    Open
                </button>
            </form>

            <section className="space-y-3">
                <nav className="flex gap-1" aria-label="Filter">
                    {(Object.keys(FILTERS) as AdminContentList['filter'][]).map((key) => (
                        <Link
                            key={key}
                            href={`/admin/content?filter=${key}`}
                            aria-current={key === filter ? 'page' : undefined}
                            className={cn(
                                'rounded-sm px-3 py-1.5 text-sm',
                                key === filter
                                    ? 'bg-muted text-foreground'
                                    : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                            )}
                        >
                            {FILTERS[key].label}
                        </Link>
                    ))}
                </nav>
                <p className="max-w-2xl text-sm text-muted-foreground">{FILTERS[filter].explain}</p>

                {list.items.length === 0 ? (
                    <div className="rounded-md border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
                        {filter === 'hidden' ? 'Nothing is hidden.' : 'No activity yet.'}
                    </div>
                ) : (
                    <ul className="divide-y divide-border rounded-md border border-border bg-card">
                        {list.items.map((item) => (
                            <li key={item.postId} className="px-4 py-3 text-sm">
                                <div className="flex flex-wrap items-baseline justify-between gap-2">
                                    <Link
                                        href={`/admin/content/${encodeURIComponent(item.postId)}`}
                                        className="font-medium text-primary hover:underline"
                                    >
                                        <code>{item.postId}</code>
                                    </Link>
                                    <span className="text-xs text-muted-foreground">
                                        {activityLine(item)}
                                    </span>
                                </div>
                                {item.hidden && (
                                    <div className="mt-1 text-xs text-destructive">
                                        Hidden {when(item.hidden.hiddenAt)}
                                        {item.hidden.reason && `: ${item.hidden.reason}`}
                                    </div>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </div>
    );
}
