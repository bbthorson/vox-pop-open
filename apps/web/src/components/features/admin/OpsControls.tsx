'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { AdminReenrichResult, AdminSweepResult } from 'shared/api-codecs';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Field } from '@vox-pop/ui/components/ui/field';
import { Notice } from '@vox-pop/ui/components/ui/notice';

/**
 * The Ops screen's two actions (`specs/admin-dashboard.md` § 6.4).
 *
 * Both require a typed reason before the button enables (§ 9) — it is the field
 * that makes the audit log worth reading later, and the BFF refuses the call
 * without one anyway. Both call `router.refresh()` on success so the queue
 * lists the server rendered pick up what just changed.
 */

function errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : 'The request failed';
}

/** Labels for the sweep's counters, in the order an operator reads them. */
const SWEEP_COUNTS: { key: keyof AdminSweepResult; label: string }[] = [
    { key: 'examined', label: 'Examined' },
    { key: 'scored', label: 'Scored' },
    { key: 'stillPending', label: 'Still pending' },
    { key: 'unavailable', label: 'No transcript coming' },
    { key: 'gated', label: 'Gated (not Creator Pro)' },
    { key: 'errors', label: 'Errors' },
    { key: 'alreadyComplete', label: 'Already complete' },
    { key: 'notConfigured', label: 'Scoring not configured' },
];

export function SweepPanel() {
    const api = useAuthenticatedApi();
    const router = useRouter();
    const [reason, setReason] = useState('');
    const [limit, setLimit] = useState('');
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<AdminSweepResult | null>(null);
    const [error, setError] = useState<string | null>(null);

    const parsedLimit = limit.trim() === '' ? undefined : Number(limit);
    const limitValid =
        parsedLimit === undefined ||
        (Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 500);

    async function run() {
        setBusy(true);
        setError(null);
        try {
            const data = await api.postData<AdminSweepResult>('/admin/ops/enrichment-sweep', {
                reason: reason.trim(),
                ...(parsedLimit !== undefined ? { limit: parsedLimit } : {}),
            });
            setResult(data);
            setReason('');
            router.refresh();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
                <Field label="Reason" htmlFor="sweep-reason">
                    <Input
                        id="sweep-reason"
                        value={reason}
                        maxLength={500}
                        placeholder="Why you are running it"
                        onChange={(e) => setReason(e.target.value)}
                    />
                </Field>
                <Field
                    label="Limit"
                    htmlFor="sweep-limit"
                    optional
                    error={limitValid ? undefined : '1 to 500'}
                >
                    <Input
                        id="sweep-limit"
                        inputMode="numeric"
                        value={limit}
                        placeholder="100"
                        onChange={(e) => setLimit(e.target.value)}
                    />
                </Field>
            </div>
            <Button
                size="sm"
                onClick={run}
                isLoading={busy}
                disabled={busy || reason.trim() === '' || !limitValid}
            >
                Run sweep
            </Button>

            {error && <Notice tone="destructive">{error}</Notice>}

            {result && (
                <div className="rounded-md border border-border bg-card px-4 py-3">
                    <div className="mb-2 text-xs text-muted-foreground">
                        Last run took {result.durationMs} ms
                    </div>
                    <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
                        {SWEEP_COUNTS.map(({ key, label }) => (
                            <div key={key} className="flex justify-between gap-2">
                                <dt className="text-muted-foreground">{label}</dt>
                                <dd className="font-medium tabular-nums">{result[key]}</dd>
                            </div>
                        ))}
                    </dl>
                </div>
            )}
        </div>
    );
}

/** What one re-run did, in words an operator can act on. */
function describeOutcome(result: AdminReenrichResult): string {
    switch (result.status) {
        case 'scored':
            return 'Scored.';
        case 'pending':
            return 'Transcript is still processing at Antiphony. Nothing to do yet.';
        case 'unavailable':
            return result.reason === 'not-found'
                ? 'Antiphony has no such post. Marked as an error; scripts/prune-orphan-enrichments.ts removes these.'
                : `No transcript is coming (Antiphony: ${result.reason ?? 'unavailable'}).`;
        case 'already-complete':
            return 'Already complete. Tick "Re-score even if already complete" to run it again.';
        case 'not-configured':
            return 'Scoring is not configured on this deployment (the Workers AI binding is not bound).';
        case 'gated':
            return 'Skipped: the prompt owner is not on Creator Pro.';
        case 'error':
            return `Failed: ${result.message ?? 'unknown error'}. Safe to retry.`;
    }
}

/**
 * Re-run enrichment for one reply. With `postId` it renders inline on a queue
 * row; without, it asks for the id.
 */
export function ReenrichControl({ postId: fixedPostId }: { postId?: string }) {
    const api = useAuthenticatedApi();
    const router = useRouter();
    const [postId, setPostId] = useState(fixedPostId ?? '');
    const [reason, setReason] = useState('');
    const [force, setForce] = useState(false);
    const [busy, setBusy] = useState(false);
    const [outcome, setOutcome] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const id = postId.trim();
    const inline = fixedPostId !== undefined;

    async function run() {
        setBusy(true);
        setError(null);
        setOutcome(null);
        try {
            const data = await api.postData<AdminReenrichResult>(
                `/admin/ops/replies/${encodeURIComponent(id)}/reenrich`,
                { reason: reason.trim(), force },
            );
            setOutcome(describeOutcome(data));
            setReason('');
            router.refresh();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="space-y-2">
            <div className={inline ? 'flex flex-wrap items-end gap-2' : 'grid gap-3 sm:grid-cols-2'}>
                {!inline && (
                    <Field label="Reply post id" htmlFor="reenrich-id">
                        <Input
                            id="reenrich-id"
                            value={postId}
                            onChange={(e) => setPostId(e.target.value)}
                        />
                    </Field>
                )}
                <Field
                    label="Reason"
                    htmlFor={`reenrich-reason-${fixedPostId ?? 'form'}`}
                    className={inline ? 'min-w-48 flex-1' : undefined}
                >
                    <Input
                        id={`reenrich-reason-${fixedPostId ?? 'form'}`}
                        value={reason}
                        maxLength={500}
                        placeholder="Why you are re-running it"
                        onChange={(e) => setReason(e.target.value)}
                    />
                </Field>
                {inline && (
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={run}
                        isLoading={busy}
                        disabled={busy || reason.trim() === ''}
                    >
                        Re-run
                    </Button>
                )}
            </div>
            {!inline && (
                <div className="flex items-center gap-4">
                    <label className="flex items-center gap-2 text-sm text-muted-foreground">
                        <input
                            type="checkbox"
                            checked={force}
                            onChange={(e) => setForce(e.target.checked)}
                        />
                        Re-score even if already complete
                    </label>
                    <Button
                        size="sm"
                        onClick={run}
                        isLoading={busy}
                        disabled={busy || id === '' || reason.trim() === ''}
                    >
                        Re-enrich
                    </Button>
                </div>
            )}
            {outcome && <p className="text-sm text-foreground">{outcome}</p>}
            {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
    );
}
