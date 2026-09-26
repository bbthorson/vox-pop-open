'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { AdminUserDisableResult } from 'shared/api-codecs';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Field } from '@vox-pop/ui/components/ui/field';
import { Notice } from '@vox-pop/ui/components/ui/notice';

/**
 * Disable or re-enable one account (`specs/admin-dashboard.md` § 6.2).
 *
 * A typed reason enables the button, and disabling asks once more before it
 * runs (§ 9): it signs the person out everywhere, which is the one effect here
 * an operator cannot take back by pressing the other button.
 */
export function DisableUserControl({ uid, status }: { uid: string; status: string }) {
    const api = useAuthenticatedApi();
    const router = useRouter();
    const [reason, setReason] = useState('');
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const disabling = status !== 'disabled';

    async function run() {
        setBusy(true);
        setError(null);
        try {
            await api.postData<AdminUserDisableResult>(
                `/admin/users/${encodeURIComponent(uid)}/disable`,
                { disabled: disabling, reason: reason.trim() },
            );
            setReason('');
            setConfirming(false);
            router.refresh();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'The request failed');
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="space-y-3 rounded-md border border-border bg-card px-4 py-3">
            <p className="text-sm text-muted-foreground">
                {disabling
                    ? 'Disabling signs this account out everywhere and refuses new sign-ins. Their profile, handle and content stay as they are.'
                    : 'This account is disabled. Re-enabling lets them sign in again; nothing else changes.'}
            </p>
            <Field label="Reason" htmlFor="disable-reason">
                <Input
                    id="disable-reason"
                    value={reason}
                    maxLength={500}
                    placeholder={disabling ? 'Why you are disabling it' : 'Why you are re-enabling it'}
                    onChange={(e) => {
                        setReason(e.target.value);
                        setConfirming(false);
                    }}
                />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
                {disabling && confirming ? (
                    <>
                        <Button size="sm" variant="destructive" onClick={run} isLoading={busy} disabled={busy}>
                            Yes, disable and sign out
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setConfirming(false)} disabled={busy}>
                            Cancel
                        </Button>
                    </>
                ) : (
                    <Button
                        size="sm"
                        variant={disabling ? 'destructive' : 'default'}
                        onClick={disabling ? () => setConfirming(true) : run}
                        isLoading={busy}
                        disabled={busy || reason.trim() === ''}
                    >
                        {disabling ? 'Disable account' : 'Re-enable account'}
                    </Button>
                )}
            </div>
            {error && <Notice tone="destructive">{error}</Notice>}
        </div>
    );
}
