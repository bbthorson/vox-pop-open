'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { AdminRedriveResult } from 'shared/api-codecs';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Field } from '@vox-pop/ui/components/ui/field';

/**
 * Re-queue Antiphony audio processing for one post, from the Processing screen.
 *
 * Retrying failed stages is a separate tick and off by default: a failed
 * transcribe or denoise re-run spends again, so it is asked for, never implied
 * (the processing-health spec in bbthorson/antiphony). A reason is required,
 * as on every admin mutation — the BFF refuses the call without one.
 */

function describe(result: AdminRedriveResult): string {
    const stages = Object.entries(result.stages)
        .map(([stage, status]) => `${stage} ${status}`)
        .join(', ');
    return result.dispatched
        ? `Queued. Stages now: ${stages}.`
        : `Nothing left pending, so nothing was queued. Stages: ${stages}.`;
}

export function RedriveControl({ postId, hasFailed }: { postId: string; hasFailed: boolean }) {
    const api = useAuthenticatedApi();
    const router = useRouter();
    const [reason, setReason] = useState('');
    const [retryFailed, setRetryFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [outcome, setOutcome] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    async function run() {
        setBusy(true);
        setError(null);
        setOutcome(null);
        try {
            const data = await api.postData<AdminRedriveResult>(
                `/admin/ops/processing/${encodeURIComponent(postId)}/redrive`,
                { reason: reason.trim(), ...(retryFailed ? { retryFailed: true } : {}) },
            );
            setOutcome(describe(data));
            setReason('');
            router.refresh();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'The request failed');
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="space-y-2">
            <div className="flex flex-wrap items-end gap-2">
                <Field label="Reason" htmlFor={`redrive-reason-${postId}`} className="min-w-48 flex-1">
                    <Input
                        id={`redrive-reason-${postId}`}
                        value={reason}
                        maxLength={500}
                        placeholder="Why you are re-queueing it"
                        onChange={(e) => setReason(e.target.value)}
                    />
                </Field>
                {hasFailed && (
                    <label className="flex items-center gap-2 pb-2 text-sm text-muted-foreground">
                        <input
                            type="checkbox"
                            checked={retryFailed}
                            onChange={(e) => setRetryFailed(e.target.checked)}
                        />
                        Retry failed stages
                    </label>
                )}
                <Button
                    size="sm"
                    variant="outline"
                    onClick={run}
                    isLoading={busy}
                    disabled={busy || reason.trim() === ''}
                >
                    Redrive
                </Button>
            </div>
            {outcome && <p className="text-sm text-foreground">{outcome}</p>}
            {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
    );
}
