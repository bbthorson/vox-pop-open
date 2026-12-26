'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { AdminReportResolveResult } from 'shared/api-codecs';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Notice } from '@vox-pop/ui/components/ui/notice';

/**
 * Close one prompt's open reports (`docs/moderation.md`): hide the prompt and
 * close them, or dismiss them and leave it up. Either needs a reason, which the
 * audit log keeps. `alreadyHidden` turns "Hide" into "Close as hidden", since
 * the takedown is already in place and only the reports are left.
 */
export function ResolveReportControl({
    subjectId,
    alreadyHidden,
    canHide = true,
}: {
    subjectId: string;
    alreadyHidden: boolean;
    /** False for a private prompt: there is no public page to hide. */
    canHide?: boolean;
}) {
    const api = useAuthenticatedApi();
    const router = useRouter();
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState<'hide' | 'dismiss' | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);

    async function run(action: 'hide' | 'dismiss') {
        setBusy(action);
        setError(null);
        try {
            const result = await api.postData<AdminReportResolveResult>(
                `/admin/reports/prompt/${encodeURIComponent(subjectId)}/resolve`,
                { action, reason: reason.trim() },
            );
            // Zero closed means another operator got there first.
            if (result.resolved === 0) setNotice('These reports were already handled.');
            setReason('');
            router.refresh();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'The request failed');
        } finally {
            setBusy(null);
        }
    }

    const inputId = `report-reason-${subjectId}`;
    const empty = reason.trim() === '';

    return (
        <div className="mt-3 space-y-2">
            <label htmlFor={inputId} className="sr-only">
                Reason
            </label>
            <div className="flex flex-wrap gap-2">
                <Input
                    id={inputId}
                    value={reason}
                    maxLength={500}
                    placeholder="Reason (kept in the audit log)"
                    onChange={(e) => setReason(e.target.value)}
                    className="h-9 min-w-56 flex-1"
                />
                {canHide && (
                    <Button
                        size="sm"
                        variant="destructive"
                        onClick={() => run('hide')}
                        isLoading={busy === 'hide'}
                        disabled={busy !== null || empty}
                    >
                        {alreadyHidden ? 'Close as hidden' : 'Hide prompt'}
                    </Button>
                )}
                <Button
                    size="sm"
                    variant="outline"
                    onClick={() => run('dismiss')}
                    isLoading={busy === 'dismiss'}
                    disabled={busy !== null || empty}
                >
                    Dismiss
                </Button>
            </div>
            {notice && <Notice>{notice}</Notice>}
            {error && <Notice tone="destructive">{error}</Notice>}
        </div>
    );
}
