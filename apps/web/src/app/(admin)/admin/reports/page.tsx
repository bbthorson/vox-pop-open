import Link from 'next/link';
import { notFound } from 'next/navigation';
import { REPORT_REASON_LABELS, REPORT_REASONS } from 'shared/api-codecs';
import type { AdminReportGroup } from 'shared/api-codecs';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { ResolveReportControl } from '@/components/features/admin/ResolveReportControl';

/**
 * Reports — what readers flagged, waiting longest first (`docs/moderation.md`).
 *
 * One row per reported prompt, with every open report on it folded in. The
 * prompt itself is on its Content page (title, audio, transcript); this screen
 * is for deciding, and links there for looking. Hiding from here is the same
 * takedown as the Content screen's, and closes the reports in the same step.
 *
 * Report details are reporter-written: rendered as text, never as markup.
 */

export const dynamic = 'force-dynamic';

function when(iso: string): string {
    return new Date(iso).toLocaleString();
}

/** "2 Spam · 1 Harassment or hate", in the reasons' fixed order. */
function reasonLine(reasons: AdminReportGroup['reasons']): string {
    return REPORT_REASONS.filter((r) => reasons[r])
        .map((r) => `${reasons[r]} ${REPORT_REASON_LABELS[r]}`)
        .join(' · ');
}

export default async function AdminReportsPage() {
    const queue = await serverProxy.admin.getReports();
    if (!queue) notFound();

    return (
        <div className="space-y-6">
            <div className="space-y-1">
                <h1 className="font-heading text-xl font-semibold">Reports</h1>
                <p className="max-w-2xl text-sm text-muted-foreground">
                    Open reports from readers, one row per prompt, the one waiting longest first. Reports
                    are anonymous. Open a prompt to hear it before you decide.
                </p>
            </div>

            {queue.items.length === 0 ? (
                <div className="rounded-md border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
                    No open reports.
                </div>
            ) : (
                <ul className="divide-y divide-border rounded-md border border-border bg-card">
                    {queue.items.map((item) => (
                        <li key={`${item.subjectType}/${item.subjectId}`} className="px-4 py-3 text-sm">
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                                {item.privateAuthorUid ? (
                                    <span className="font-medium">
                                        <code>{item.subjectId}</code>
                                    </span>
                                ) : (
                                    <Link
                                        href={`/admin/content/${encodeURIComponent(item.subjectId)}`}
                                        className="font-medium text-primary hover:underline"
                                    >
                                        <code>{item.subjectId}</code>
                                    </Link>
                                )}
                                <span className="text-xs text-muted-foreground">
                                    {item.openCount} open · first {when(item.firstReportedAt)}
                                    {item.openCount > 1 && ` · last ${when(item.lastReportedAt)}`}
                                </span>
                            </div>
                            <div className="mt-1 text-xs">{reasonLine(item.reasons)}</div>
                            {item.privateAuthorUid && (
                                <div className="mt-1 text-xs text-muted-foreground">
                                    A private prompt, so it can&apos;t be played or hidden here. Sent by{' '}
                                    <Link
                                        href={`/admin/users/${encodeURIComponent(item.privateAuthorUid)}`}
                                        className="text-primary hover:underline"
                                    >
                                        this account
                                    </Link>
                                    .
                                </div>
                            )}
                            {item.details.length > 0 && (
                                <ul className="mt-2 space-y-1">
                                    {item.details.map((d, i) => (
                                        <li
                                            key={i}
                                            className="whitespace-pre-wrap rounded-sm bg-muted px-2 py-1 text-xs text-muted-foreground"
                                        >
                                            {d}
                                        </li>
                                    ))}
                                </ul>
                            )}
                            {item.hidden && (
                                <div className="mt-2 text-xs text-destructive">
                                    Already hidden {when(item.hidden.hiddenAt)}
                                    {item.hidden.reason && `: ${item.hidden.reason}`}
                                </div>
                            )}
                            <ResolveReportControl
                                subjectId={item.subjectId}
                                alreadyHidden={item.hidden !== null}
                                canHide={item.privateAuthorUid === null}
                            />
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
