import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { toast } from '@/components/Toast';
import { queryKeys } from '@/lib/query-keys';
import * as push from '@/services/push';

/**
 * The soft-ask that precedes the OS permission prompt.
 *
 * **Why an in-app dialog first.** On Android 13+ the runtime
 * POST_NOTIFICATIONS prompt is a one-shot resource: two dismissals and the OS
 * stops offering it, leaving the system settings app as the only way back. So
 * the OS prompt is never fired speculatively — this dialog absorbs the "no",
 * which costs nothing and is reversible, and only a "yes" spends the real one.
 *
 * **Why here.** `armed` is raised by `app/replies/[id].tsx` when the user
 * actually plays a voicemail — the moment the feature explains itself. Someone
 * who has just listened to a message knows what "tell me when the next one
 * lands" is worth; someone who opened the app thirty seconds ago does not. That
 * is the whole reason this is not wired to launch, or to sign-in, or to the
 * first render of the Inbox tab.
 *
 * Shown at most once per install, either answer (see `markPrimerSeen`). The
 * Account screen's toggle is the permanent way in and out.
 */
export function PushPrimer({ armed }: { armed: boolean }) {
    const { user } = useAuth();
    const queryClient = useQueryClient();
    const [visible, setVisible] = useState(false);
    const [isRequesting, setIsRequesting] = useState(false);
    const uid = user?.uid ?? null;

    /**
     * Eligibility is checked when `armed` first goes true, not on mount: the
     * checks touch AsyncStorage and the notification module, and doing that on
     * every voicemail opened would spend it on the overwhelmingly common case
     * where the answer is "already decided".
     */
    useEffect(() => {
        if (!armed || !uid) return;
        let cancelled = false;

        void (async () => {
            const [{ status, canAskAgain }, seen] = await Promise.all([
                push.getPermission(),
                push.hasSeenPrimer(),
            ]);
            // `undetermined` only: an already-granted device needs nothing, and
            // a denied one cannot be helped by a dialog — both would just be an
            // interruption between the user and the voicemail they are playing.
            if (cancelled || seen || status !== 'undetermined' || !canAskAgain) return;
            // A device that cannot hold an FCM registration would show a prompt
            // that grants a permission nothing can use.
            if ((await push.getDeviceToken()) == null || cancelled) return;

            setVisible(true);
        })();

        return () => {
            cancelled = true;
        };
    }, [armed, uid]);

    async function onConfirm() {
        setIsRequesting(true);
        try {
            await push.markPrimerSeen();
            const { status } = await push.requestPermission();
            if (status !== 'granted') {
                toast.message('Notifications stay off. You can turn them on in Settings.');
                return;
            }
            await push.registerDevice();
            toast.success('Notifications on.');
        } catch (error) {
            toast.error(
                error instanceof Error ? error.message : 'Could not turn notifications on.',
            );
        } finally {
            setIsRequesting(false);
            setVisible(false);
            // The Account toggle reads the same state and may be cached.
            void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
        }
    }

    function onCancel() {
        setVisible(false);
        void push.markPrimerSeen();
    }

    return (
        <ConfirmDialog
            visible={visible}
            onCancel={onCancel}
            onConfirm={() => void onConfirm()}
            isLoading={isRequesting}
            title="Know when a voicemail lands?"
            description={
                'Vox Pop can notify you when someone leaves you a voicemail, so you can listen ' +
                'without checking. Nothing else is sent — no marketing, no digests. You can turn ' +
                'this off any time in Settings → Account.'
            }
            confirmLabel="Notify me"
            cancelLabel="Not now"
            testID="push-primer-dialog"
        />
    );
}
