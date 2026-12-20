import Link from 'next/link';
import { CheckCircle2, XCircle } from 'lucide-react';
import { notFound } from 'next/navigation';
import type { AdminOverview, AdminUpstreamHealth } from 'shared/api-codecs';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { Tile } from './_tile';
import { VolumeBand } from './_volume-band';

/**
 * Overview — the console's landing screen (`specs/admin-dashboard.md` § 6.1).
 *
 * Three bands: **upstream health**, **the enrichment pipeline**, and
 * **volume** — Antiphony's own counts (§ 6.6) beside the app layer's reply
 * count, so the two can be seen to agree or not (`_volume-band.tsx`).
 *
 * The pipeline band is what justifies the whole screen. `examined: 100,
 * scored: 0` on every sweep pass is the shape of a stuck pipeline, and
 * `enrichment-sweep.ts` already says that should be visible without a log dive.
 * Two tiles render that sentence, for its two causes: "stuck" is a reply the
 * sweep has stopped reaching, and "retrying after failure" is one it reaches
 * every pass and fails on. The second is the one that matters when the model
 * itself is broken — the sweep re-stamps every attempt, so those replies never
 * age into "stuck" (2026-10: a scorer failed every call and this screen showed
 * nothing but "awaiting enrichment").
 */

export const dynamic = 'force-dynamic';

/** One health dot plus its latency figure. */
function HealthDot({ name, health }: { name: string; health: AdminUpstreamHealth }) {
    return (
        <div className="flex items-center gap-3 rounded-md border border-border bg-card px-4 py-3">
            {/* An icon, not a coloured dot: healthy and failing must differ in
                shape for a reader who cannot tell the two hues apart. */}
            {health.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden />
            ) : (
                <XCircle className="h-4 w-4 shrink-0 text-destructive" aria-hidden />
            )}
            <div className="min-w-0">
                <div className="text-sm font-medium">
                    {name}
                    {/* Reported, not hidden. A green dot for a service that
                        isn't running is how an operator learns to trust a tile
                        that cannot be trusted. */}
                    {health.stub && (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                            (local stub)
                        </span>
                    )}
                </div>
                <div className="text-xs text-muted-foreground">
                    {/* The latency is shown on failures too: a probe that fails
                        at the 2s timeout and one that fails at 4ms with a
                        refused connection are different incidents. */}
                    {health.ok ? `${health.latencyMs} ms` : (health.error ?? 'unavailable')}
                    {!health.ok && ` · ${health.latencyMs} ms`}
                </div>
            </div>
            <span className="sr-only">{health.ok ? 'healthy' : 'unhealthy'}</span>
        </div>
    );
}

function PipelineBand({ overview }: { overview: AdminOverview }) {
    const { pipeline, windows } = overview;

    // Null, not zeroes. Zeroed tiles read as "nothing is queued, all is well" —
    // the most misleading thing this screen could say during an outage — so the
    // BFF reports null and the band says so.
    if (!pipeline) {
        return (
            <div className="rounded-md border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
                Pipeline counts are unavailable — the store did not answer. This is not
                &ldquo;nothing is queued&rdquo;; it is &ldquo;we don&apos;t know&rdquo;.
            </div>
        );
    }

    return (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Tile
                label="Awaiting enrichment"
                value={pipeline.pending}
                hint="Queued for scoring; includes the two below"
            />
            {/* Absent only from a BFF older than this console (see
                `AdminPipelineCountsSchema`). */}
            {pipeline.retrying !== undefined && (
                <Tile
                    label="Retrying after failure"
                    value={pipeline.retrying}
                    hint="Last attempt failed; reasons on the Ops screen"
                    alarm
                />
            )}
            <Tile
                label={`Stuck > ${windows.stuckAfterMinutes / 60}h`}
                value={pipeline.stuck}
                hint="Pending and not attempted since"
                alarm
            />
            <Tile
                label={`Scored, last ${windows.scoredWithinHours}h`}
                value={pipeline.scoredRecently}
                // The all-time figure rides in the hint rather than a sixth
                // tile: without it a settled pipeline reads as all zeros beside
                // a non-zero reply count, with nothing saying where they went.
                hint={
                    pipeline.scored === undefined
                        ? 'Completed in the window'
                        : `Completed in the window · ${pipeline.scored} all time`
                }
            />
            {/* Not "retryable": the only writer of `error` is a failed Antiphony
                transcription, and the sweep claims `pending` only. The Ops
                screen lists them. */}
            <Tile
                label="Errors"
                value={pipeline.errors}
                hint="No transcript coming; reasons on Ops"
                alarm
            />
        </div>
    );
}

export default async function AdminOverviewPage() {
    const overview = await serverProxy.admin.getOverview();

    // Null means the BFF answered 404 — `requireAdmin()` refusing. The layout's
    // gate already covers the normal case; this is the race where an operator's
    // DID is removed between the two calls, and it must land on the same 404 the
    // layout would have produced rather than crashing on a null read.
    if (!overview) {
        notFound();
    }

    return (
        <div className="space-y-8">
            <h1 className="font-heading text-xl font-semibold">Overview</h1>
            <section className="space-y-3">
                <h2 className="font-heading text-sm uppercase tracking-wide text-muted-foreground">
                    Upstream health
                </h2>
                <div className="grid gap-3 sm:grid-cols-2">
                    <HealthDot name="Antiphony" health={overview.health.antiphony} />
                    {/* Named outright rather than derived from a store
                        discriminator: there is one database (Neon Postgres),
                        so there is no choice to report. */}
                    <HealthDot name="Neon" health={overview.health.database} />
                </div>
            </section>

            {/* Reader reports (`docs/moderation.md`). First after health: an
                unread report is the one thing on this screen a person is
                waiting on. Absent from a BFF older than this console. */}
            {overview.openReports !== undefined && (
                <section className="space-y-3">
                    <h2 className="font-heading text-sm uppercase tracking-wide text-muted-foreground">
                        Moderation
                    </h2>
                    {overview.openReports === null ? (
                        <div className="rounded-md border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
                            The open report count is unavailable.
                        </div>
                    ) : (
                        <div className="grid gap-3 sm:grid-cols-3">
                            <Link href="/admin/reports" className="block hover:opacity-90">
                                <Tile label="Open reports" value={overview.openReports} alarm />
                            </Link>
                        </div>
                    )}
                </section>
            )}

            <section className="space-y-3">
                <h2 className="font-heading text-sm uppercase tracking-wide text-muted-foreground">
                    Reply enrichment pipeline
                </h2>
                <PipelineBand overview={overview} />
                <p className="text-xs text-muted-foreground">
                    {pipelineGatedNote(overview)}{' '}
                    <Link href="/admin/ops" className="text-primary hover:underline">
                        See the replies behind these numbers on Ops.
                    </Link>
                </p>
            </section>

            <section className="space-y-3">
                <h2 className="font-heading text-sm uppercase tracking-wide text-muted-foreground">
                    Volume
                </h2>
                <VolumeBand volume={overview.volume} />
            </section>

            <p className="text-xs text-muted-foreground">
                Generated {new Date(overview.generatedAt).toLocaleString()}.
            </p>
        </div>
    );
}

/**
 * The `gated` count, in words rather than as a fifth tile.
 *
 * It is not a health signal — a gated record is a reply an *upgrade* would
 * unlock, not a failure — so putting it beside "stuck" and "errors" would teach
 * the operator to read a normal business outcome as an alarm.
 */
function pipelineGatedNote(overview: AdminOverview): string {
    if (!overview.pipeline) return '';
    const { gated } = overview.pipeline;
    if (gated === 0) return 'No replies are gated behind a creator_pro upgrade.';
    return `${gated} ${gated === 1 ? 'reply is' : 'replies are'} gated behind a creator_pro upgrade — not a failure, and no sweep will clear them.`;
}
