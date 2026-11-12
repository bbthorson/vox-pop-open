import type { AdminVolume } from 'shared/api-codecs';
import type { StatCounts } from 'shared/types/stats';
import { Tile } from './_tile';

/**
 * The Overview's volume band (`specs/admin-dashboard.md` § 6.1 band 3, § 6.6).
 *
 * Antiphony's tenancy-wide counts (`dev.antiphony.tenant.getStats`), and beside
 * them the one count the app layer keeps of its own: replies, one enrichment
 * record each. The comparison is the point. A gap between the two is the only
 * monitor for a write that landed upstream and failed here (or the reverse),
 * so the band shows both numbers and the difference rather than either alone.
 *
 * There is no app-layer prompt figure to compare: `prompt_app_state` rows are
 * created lazily, so a count of them is an undercount by design (§ 6.5) and
 * would show a gap that means nothing.
 *
 * Prefixed `_` so Next treats the file as private and does not route it.
 */

/** Hosted + remote, for the figures that compare across both. */
function sum(a: StatCounts, b: StatCounts): StatCounts {
    return { posts: a.posts + b.posts, prompts: a.prompts + b.prompts, replies: a.replies + b.replies };
}

function CountsRow({ label, counts }: { label: string; counts: StatCounts }) {
    return (
        <tr className="border-b border-border last:border-0">
            <th scope="row" className="px-3 py-2 text-left font-medium">
                {label}
            </th>
            <td className="px-3 py-2 text-right tabular-nums">{counts.posts.toLocaleString()}</td>
            <td className="px-3 py-2 text-right tabular-nums">{counts.prompts.toLocaleString()}</td>
            <td className="px-3 py-2 text-right tabular-nums">{counts.replies.toLocaleString()}</td>
        </tr>
    );
}

export function VolumeBand({ volume }: { volume: AdminVolume | null | undefined }) {
    // Null, not zeroes, for the reason the pipeline band gives: zeroed counts
    // would say "nothing has been posted", and the truth is "we don't know".
    // Undefined is a BFF older than this console, which never sends the band.
    if (!volume) {
        return (
            <div className="rounded-md border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
                {volume === null
                    ? 'Volume counts are unavailable — Antiphony’s stats did not answer. This is not “nothing was posted”; it is “we don’t know”.'
                    : 'Volume counts are not reported by this BFF.'}
            </div>
        );
    }

    const { posts, remotePosts, asOf } = volume.antiphony;
    const all = sum(posts.totals, remotePosts.totals);

    return (
        <div className="space-y-3">
            <div className="overflow-x-auto rounded-md border border-border bg-card">
                <table className="w-full text-sm">
                    <caption className="sr-only">Hosted posts at Antiphony</caption>
                    <thead className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
                        <tr>
                            <th scope="col" className="px-3 py-2 text-left font-medium">
                                Hosted posts
                            </th>
                            <th scope="col" className="px-3 py-2 text-right font-medium">Posts</th>
                            <th scope="col" className="px-3 py-2 text-right font-medium">Prompts</th>
                            <th scope="col" className="px-3 py-2 text-right font-medium">Replies</th>
                        </tr>
                    </thead>
                    <tbody>
                        <CountsRow label="All time" counts={posts.totals} />
                        <CountsRow label="Last 24h" counts={posts.windows.last24h} />
                        <CountsRow label="Last 7d" counts={posts.windows.last7d} />
                    </tbody>
                </table>
            </div>

            <p className="text-sm text-muted-foreground">
                Remote posts (registered): {remotePosts.totals.posts.toLocaleString()} —{' '}
                {remotePosts.totals.prompts.toLocaleString()} prompts,{' '}
                {remotePosts.totals.replies.toLocaleString()} replies;{' '}
                {remotePosts.windows.last7d.posts.toLocaleString()} in the last 7d.
            </p>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Tile label="Prompts at Antiphony" value={all.prompts} hint="Hosted + remote" />
                <Tile label="Replies at Antiphony" value={all.replies} hint="Hosted + remote" />
                {volume.appLayer ? (
                    <>
                        <Tile
                            label="Replies the app knows"
                            value={volume.appLayer.replies}
                            hint="One enrichment record each"
                        />
                        <Tile
                            label="Reply gap"
                            value={all.replies - volume.appLayer.replies}
                            hint="Antiphony minus app; non-zero means the two have diverged"
                        />
                    </>
                ) : (
                    <div className="rounded-md border border-dashed border-border px-4 py-3 text-xs text-muted-foreground sm:col-span-2">
                        The app layer&apos;s reply count is unavailable — the store did not answer, so
                        there is nothing to compare against.
                    </div>
                )}
            </div>

            <p className="text-xs text-muted-foreground">
                Antiphony counts as of {new Date(asOf).toLocaleString()}, cached for up to a minute.
                {volume.stub && ' From the local Antiphony stub, not a real platform.'}
            </p>
        </div>
    );
}
