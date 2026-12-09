import { notFound } from 'next/navigation';
import type { ProcessingIssue, ProcessingIssueList, StageStatusCounts } from 'shared/types/processing-health';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { Notice } from '@vox-pop/ui/components/ui/notice';
import { cn } from '@vox-pop/ui/lib/utils';
import { RedriveControl } from '@/components/features/admin/RedriveControl';

/**
 * Processing — is Antiphony's audio pipeline working for our posts?
 *
 * Reads `dev.antiphony.tenant.getProcessingHealth` through the BFF: per-stage
 * status counts over the last week, the posts stuck `pending` with no live
 * runner, and the posts with a failed stage and the reason it failed. Each
 * listed post can be re-queued (an audited redrive).
 *
 * This is the platform's side of the audio — denoise, trim, transcribe,
 * waveform, assess. Our own scoring of replies is on the Ops screen.
 */

export const dynamic = 'force-dynamic';

const STAGES = ['denoise', 'trim', 'transcribe', 'waveform', 'assess'] as const;
const STATUSES = ['pending', 'ready', 'failed', 'skipped'] as const satisfies readonly (keyof StageStatusCounts)[];

function when(iso: string): string {
    return new Date(iso).toLocaleString();
}

function IssueRow({ issue }: { issue: ProcessingIssue }) {
    const stages = Object.entries(issue.stages);
    const hasFailed = stages.some(([, status]) => status === 'failed');
    const leaseLive = issue.leaseUntil !== undefined && new Date(issue.leaseUntil) > new Date();
    return (
        <li className="space-y-2 px-4 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="flex items-baseline gap-2">
                    <code className="text-sm">{issue.id}</code>
                    <span className="text-xs text-muted-foreground">{issue.kind}</span>
                </span>
                <span className="text-xs text-muted-foreground">
                    Created {when(issue.createdAt)} · last change {when(issue.updatedAt)}
                </span>
            </div>
            <div className="flex flex-wrap gap-1.5 text-xs">
                {stages.map(([stage, status]) => (
                    <span
                        key={stage}
                        className={cn(
                            'rounded-sm border px-1.5 py-0.5',
                            status === 'failed'
                                ? 'border-destructive text-destructive'
                                : 'border-border text-muted-foreground',
                        )}
                    >
                        {stage}: {status}
                    </span>
                ))}
            </div>
            {issue.errors.length > 0 && (
                <ul className="space-y-0.5 text-xs text-muted-foreground">
                    {issue.errors.map((e) => (
                        <li key={e.stage}>
                            <span className="font-medium text-foreground">{e.stage}</span>: {e.message}{' '}
                            <span>({when(e.at)})</span>
                        </li>
                    ))}
                </ul>
            )}
            {hasFailed && issue.errors.length === 0 && (
                <p className="text-xs text-muted-foreground">
                    No reason recorded — this failure predates Antiphony recording them.
                </p>
            )}
            {issue.leaseUntil && (
                <p className="text-xs text-muted-foreground">
                    {leaseLive
                        ? `A runner holds it until ${when(issue.leaseUntil)}.`
                        : `A runner's lease lapsed at ${when(issue.leaseUntil)} — it likely died mid-pass.`}
                </p>
            )}
            <RedriveControl postId={issue.id} hasFailed={hasFailed} />
        </li>
    );
}

function IssueSection({
    title,
    explain,
    list,
}: {
    title: string;
    explain: string;
    list: ProcessingIssueList;
}) {
    return (
        <section className="space-y-3">
            <h2 className="font-heading text-sm uppercase tracking-wide text-muted-foreground">
                {title} ({list.count})
            </h2>
            <p className="max-w-2xl text-sm text-muted-foreground">{explain}</p>
            {list.items.length === 0 ? (
                <div className="rounded-md border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
                    None.
                </div>
            ) : (
                <ul className="divide-y divide-border rounded-md border border-border bg-card">
                    {list.items.map((issue) => (
                        <IssueRow key={issue.id} issue={issue} />
                    ))}
                </ul>
            )}
            {list.count > list.items.length && (
                <p className="text-xs text-muted-foreground">
                    Showing the newest {list.items.length} of {list.count}.
                </p>
            )}
        </section>
    );
}

export default async function AdminProcessingPage() {
    const result = await serverProxy.admin.getProcessingHealth();
    // Same race as the other admin pages: a DID removed between the layout's
    // gate and this read lands on the 404 rather than a crash.
    if (!result) notFound();

    const { health, unavailableReason } = result;

    return (
        <div className="space-y-10">
            <h1 className="font-heading text-xl font-semibold">Processing</h1>

            {!health ? (
                <Notice tone="destructive">
                    Antiphony&apos;s processing health is unavailable
                    {unavailableReason ? `: ${unavailableReason}` : '.'}
                </Notice>
            ) : (
                <>
                    <section className="space-y-3">
                        <h2 className="font-heading text-sm uppercase tracking-wide text-muted-foreground">
                            Stages
                        </h2>
                        <p className="max-w-2xl text-sm text-muted-foreground">
                            Posts created since {when(health.windowStart)}, by the status of each
                            stage they asked for. As of {when(health.asOf)}.
                        </p>
                        <div className="overflow-x-auto rounded-md border border-border bg-card">
                            <table className="w-full text-sm">
                                <thead>
                                    <tr className="border-b border-border text-left text-muted-foreground">
                                        <th className="px-4 py-2 font-medium">Stage</th>
                                        {STATUSES.map((s) => (
                                            <th key={s} className="px-4 py-2 text-right font-medium capitalize">
                                                {s}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {STAGES.map((stage) => (
                                        <tr key={stage} className="border-b border-border last:border-0">
                                            <td className="px-4 py-2">{stage}</td>
                                            {STATUSES.map((s) => (
                                                <td
                                                    key={s}
                                                    className={cn(
                                                        'px-4 py-2 text-right tabular-nums',
                                                        s === 'failed' &&
                                                            health.stages[stage][s] > 0 &&
                                                            'font-semibold text-destructive',
                                                    )}
                                                >
                                                    {health.stages[stage][s]}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </section>

                    <IssueSection
                        title="Stuck"
                        explain={`A stage still pending, unchanged for ${health.stuckAfterMinutes} minutes, and no live runner holding it — the job was lost. All time, not just this week. Redrive re-queues it.`}
                        list={health.stuck}
                    />

                    <IssueSection
                        title="Failed"
                        explain="Posts from this week with a failed stage, newest change first. Redrive alone does not retry a failed stage; tick “Retry failed stages” to spend on it again."
                        list={health.failed}
                    />
                </>
            )}
        </div>
    );
}
