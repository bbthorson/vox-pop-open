import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
    AdminEnrichmentQueueStatusSchema,
    type AdminEnrichmentQueueStatus,
} from 'shared/api-codecs';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { cn } from '@vox-pop/ui/lib/utils';
import { ReenrichControl, SweepPanel } from '@/components/features/admin/OpsControls';

/**
 * Ops — two buttons, and they stay two (`specs/admin-dashboard.md` § 6.4).
 *
 * Plus one read the spec did not list: the replies behind each Overview tile.
 * A count of 14 errors is a question, and the answer is *which* 14 and why —
 * without it the re-enrich button needs an id the operator has no way to find
 * short of a database query.
 */

export const dynamic = 'force-dynamic';

/**
 * What each queue means, because the Overview tile labels alone mislead: an
 * `error` record is NOT something the sweep retries.
 */
const QUEUES: Record<AdminEnrichmentQueueStatus, { label: string; explain: string }> = {
    error: {
        label: 'Errors',
        explain:
            'Replies with no transcript coming, so nothing to score: Antiphony reported transcription failed, the post is not at Antiphony at all, or the failure is from the Firestore era (Gemini or storage-path messages). The sweep never picks them up. Re-running one only helps if Antiphony has since transcribed it; a reply whose post is missing is removed by scripts/prune-orphan-enrichments.ts.',
    },
    pending: {
        label: 'Pending',
        explain:
            'Queued for scoring. Most are waiting on a transcript; a reply whose last attempt failed shows the reason under it (scoring or the Antiphony read). The scheduled sweep retries all of them, least recently attempted first; this list is in that order.',
    },
    gated: {
        label: 'Gated',
        explain:
            'The prompt owner is not on Creator Pro, so scoring was skipped. Re-running after an upgrade scores them.',
    },
};

function formatWhen(iso: string | null): string {
    return iso ? new Date(iso).toLocaleString() : 'never attempted';
}

export default async function AdminOpsPage(props: {
    searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
    const params = await props.searchParams;
    const requested = AdminEnrichmentQueueStatusSchema.safeParse(params?.queue);
    const status: AdminEnrichmentQueueStatus = requested.success ? requested.data : 'error';

    const queue = await serverProxy.admin.getEnrichmentQueue(status);
    // Same race as the Overview page: a DID removed between the layout's gate
    // and this read lands on the same 404 rather than a crash.
    if (!queue) notFound();

    return (
        <div className="space-y-10">
            <h1 className="font-heading text-xl font-semibold">Ops</h1>
            <section className="space-y-3">
                <h2 className="font-heading text-sm uppercase tracking-wide text-muted-foreground">
                    Run enrichment sweep
                </h2>
                <p className="max-w-2xl text-sm text-muted-foreground">
                    One reconciliation pass, the same one the schedule runs: it claims the
                    least recently attempted pending replies and re-checks each. Safe to repeat.
                </p>
                <SweepPanel />
            </section>

            <section className="space-y-3">
                <h2 className="font-heading text-sm uppercase tracking-wide text-muted-foreground">
                    Re-enrich one reply
                </h2>
                <ReenrichControl />
            </section>

            <section className="space-y-3">
                <h2 className="font-heading text-sm uppercase tracking-wide text-muted-foreground">
                    Reply queues
                </h2>
                <nav className="flex gap-1" aria-label="Queue">
                    {(Object.keys(QUEUES) as AdminEnrichmentQueueStatus[]).map((key) => (
                        <Link
                            key={key}
                            href={`/admin/ops?queue=${key}`}
                            aria-current={key === status ? 'page' : undefined}
                            className={cn(
                                'rounded-sm px-3 py-1.5 text-sm',
                                key === status
                                    ? 'bg-muted text-foreground'
                                    : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                            )}
                        >
                            {QUEUES[key].label}
                        </Link>
                    ))}
                </nav>
                <p className="max-w-2xl text-sm text-muted-foreground">{QUEUES[status].explain}</p>

                {queue.items.length === 0 ? (
                    <div className="rounded-md border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
                        Nothing in this queue.
                    </div>
                ) : (
                    <ul className="divide-y divide-border rounded-md border border-border bg-card">
                        {queue.items.map((item) => (
                            <li key={item.postId} className="space-y-2 px-4 py-3">
                                <div className="flex flex-wrap items-baseline justify-between gap-2">
                                    <code className="text-sm">{item.postId}</code>
                                    <span className="text-xs text-muted-foreground">
                                        Last attempt: {formatWhen(item.aiAttemptedAt)}
                                    </span>
                                </div>
                                {item.aiError && (
                                    <div className="text-xs text-muted-foreground">{item.aiError}</div>
                                )}
                                <ReenrichControl postId={item.postId} />
                            </li>
                        ))}
                    </ul>
                )}
                {queue.items.length === 50 && (
                    <p className="text-xs text-muted-foreground">Showing the first 50.</p>
                )}
            </section>
        </div>
    );
}
