import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { AdminUserSearch } from 'shared/api-codecs';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';

/**
 * Users — the support lookup screen (`specs/admin-dashboard.md` § 6.2).
 *
 * A plain GET form: the query lives in the URL, so a lookup is a link an
 * operator can paste into a note, and the page needs no client JavaScript.
 */

export const dynamic = 'force-dynamic';

/** Says how the input was read, so a surprising empty result explains itself. */
const MODE_LABEL: Record<AdminUserSearch['mode'], string> = {
    recent: 'Newest accounts',
    phone: 'Exact phone number',
    did: 'Exact DID',
    handle: 'Handle prefix or exact uid',
};

export default async function AdminUsersPage(props: {
    searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
    const params = await props.searchParams;
    const q = typeof params?.q === 'string' ? params.q : '';

    const result = await serverProxy.admin.searchUsers(q);
    if (!result) notFound();

    return (
        <div className="space-y-4">
            <h1 className="font-heading text-xl font-semibold">Users</h1>
            <form action="/admin/users" method="get" className="flex max-w-xl gap-2">
                <label htmlFor="user-search" className="sr-only">
                    Search users
                </label>
                <input
                    id="user-search"
                    name="q"
                    defaultValue={q}
                    placeholder="Handle, uid, did:…, or +phone"
                    className="h-10 flex-1 rounded-md border border-input bg-background px-3 text-sm"
                />
                <button
                    type="submit"
                    className="h-10 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground"
                >
                    Search
                </button>
            </form>
            <p className="text-xs text-muted-foreground">
                {MODE_LABEL[result.mode]} · {result.items.length} shown
                {result.items.length === 25 && ' (the first 25; narrow the search for more)'}
            </p>

            {result.items.length === 0 ? (
                <div className="rounded-md border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
                    No accounts match.
                </div>
            ) : (
                <div className="overflow-x-auto rounded-md border border-border bg-card">
                    <table className="w-full text-left text-sm">
                        <thead className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
                            <tr>
                                <th className="px-3 py-2 font-medium">Account</th>
                                <th className="px-3 py-2 font-medium">Bluesky</th>
                                <th className="px-3 py-2 font-medium">Phone</th>
                                <th className="px-3 py-2 font-medium">Plan</th>
                                <th className="px-3 py-2 font-medium">Created</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                            {result.items.map((user) => (
                                <tr key={user.uid}>
                                    <td className="px-3 py-2">
                                        <Link
                                            href={`/admin/users/${encodeURIComponent(user.uid)}`}
                                            className="font-medium text-primary hover:underline"
                                        >
                                            {user.handle ? `@${user.handle}` : user.uid}
                                        </Link>
                                        {user.displayName && (
                                            <span className="ml-2 text-muted-foreground">{user.displayName}</span>
                                        )}
                                        {user.status !== 'active' && (
                                            <span className="ml-2 text-xs uppercase text-destructive">
                                                {user.status}
                                            </span>
                                        )}
                                    </td>
                                    <td className="px-3 py-2 text-muted-foreground">
                                        {user.blueskyHandle ?? '—'}
                                    </td>
                                    <td className="px-3 py-2 tabular-nums text-muted-foreground">
                                        {user.maskedPhone ?? '—'}
                                    </td>
                                    <td className="px-3 py-2">{user.tier}</td>
                                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                                        {new Date(user.createdAt).toLocaleDateString()}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
