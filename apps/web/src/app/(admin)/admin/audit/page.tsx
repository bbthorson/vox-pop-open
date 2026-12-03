import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { AdminAuditEntry } from 'shared/api-codecs';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';

/**
 * Audit — what staff did in here, and when (`specs/admin-dashboard.md` § 7).
 *
 * A plain table, newest first, paged by cursor. The actor is the verified DID,
 * not a uid, so a master-account action reads as a break-glass action rather
 * than an anonymous one.
 */

export const dynamic = 'force-dynamic';

/** One-line rendering of a JSON blob. The audit log is for reading, not parsing. */
function summarize(value: Record<string, unknown> | null): string {
    if (!value) return '';
    return Object.entries(value)
        .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
        .join(', ');
}

function Outcome({ entry }: { entry: AdminAuditEntry }) {
    // Null means the row was written before the action and its outcome never
    // was — the process died or the fill failed. Say that, rather than
    // rendering a blank that reads as "nothing happened".
    if (!entry.result) {
        return <span className="text-warning">Outcome not recorded</span>;
    }
    return <span>{summarize(entry.result)}</span>;
}

export default async function AdminAuditPage(props: {
    searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
    const params = await props.searchParams;
    const cursor = typeof params?.cursor === 'string' ? params.cursor : null;

    const page = await serverProxy.admin.getAudit(cursor);
    if (!page) notFound();

    return (
        <div className="space-y-4">
            <h1 className="font-heading text-xl font-semibold">Audit log</h1>
            {page.items.length === 0 ? (
                <div className="rounded-md border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
                    {cursor ? 'No older entries.' : 'No admin actions have been taken yet.'}
                </div>
            ) : (
                <div className="overflow-x-auto rounded-md border border-border bg-card">
                    <table className="w-full text-left text-sm">
                        <thead className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
                            <tr>
                                <th className="px-3 py-2 font-medium">When</th>
                                <th className="px-3 py-2 font-medium">Actor</th>
                                <th className="px-3 py-2 font-medium">Action</th>
                                <th className="px-3 py-2 font-medium">Target</th>
                                <th className="px-3 py-2 font-medium">Reason</th>
                                <th className="px-3 py-2 font-medium">Outcome</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border align-top">
                            {page.items.map((entry) => (
                                <tr key={entry.id}>
                                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                                        {new Date(entry.createdAt).toLocaleString()}
                                    </td>
                                    <td className="px-3 py-2">
                                        <code className="break-all text-xs">{entry.actorDid}</code>
                                    </td>
                                    <td className="whitespace-nowrap px-3 py-2">
                                        <code className="text-xs">{entry.action}</code>
                                        {entry.params && (
                                            <div className="mt-0.5 text-xs text-muted-foreground">
                                                {summarize(entry.params)}
                                            </div>
                                        )}
                                    </td>
                                    <td className="px-3 py-2">
                                        <span className="text-muted-foreground">{entry.targetType}</span>{' '}
                                        <code className="break-all text-xs">{entry.targetId}</code>
                                    </td>
                                    <td className="px-3 py-2">{entry.reason}</td>
                                    <td className="px-3 py-2 text-xs">
                                        <Outcome entry={entry} />
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <div className="flex gap-4 text-sm">
                {cursor && (
                    <Link href="/admin/audit" className="text-primary hover:underline">
                        Newest
                    </Link>
                )}
                {page.nextCursor && (
                    <Link
                        href={`/admin/audit?cursor=${encodeURIComponent(page.nextCursor)}`}
                        className="text-primary hover:underline"
                    >
                        Older
                    </Link>
                )}
            </div>
        </div>
    );
}
