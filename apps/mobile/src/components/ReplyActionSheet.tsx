import React from 'react';
import { Archive, MailOpen, RotateCcw } from 'lucide-react-native';
import type { InboxRow, ReplyInboxStatus } from '@/db';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { ActionSheet, type ActionSheetItem } from './ActionSheet';

export interface ReplyActionSheetProps {
    /** The voicemail the sheet is acting on. `null` keeps it closed. */
    reply: InboxRow | null;
    onClose: () => void;
    onMarkUnread: (replyId: string) => void;
    onStatusChange: (replyId: string, status: ReplyInboxStatus) => void;
}

/**
 * Per-voicemail action menu — the port of `apps/web`'s `ReplyListItemMenu`.
 *
 * Same action set (Mark unread / Archive / Restore) arriving from the bottom of
 * the screen instead of anchored under the control that opened it: see
 * {@link ActionSheet} for why a dropdown is the wrong shape on a phone.
 *
 * **No Delete**, matching web. `PATCH /replies/{id}/status` accepts
 * `live | archived` only, and actually destroying the audio would mean deleting
 * the Antiphony post — a platform concern in another repo. Archive is the
 * terminal action here, and it is reversible.
 *
 * **Mark unread only on a read voicemail.** There is nothing to undo on an
 * unread one, and since opening a voicemail marks it read, this is the escape
 * hatch from that automatic write.
 *
 * Driven by the row itself rather than by booleans: the caller already has the
 * row it opened the sheet from, and passing `reply` means the item set cannot
 * disagree with the voicemail it is about.
 */
export function ReplyActionSheet({
    reply,
    onClose,
    onMarkUnread,
    onStatusChange,
}: ReplyActionSheetProps) {
    const colors = useThemeColors();

    // Hooks have run; now it is safe to skip the rest. A closed sheet renders
    // nothing rather than a `<Modal visible={false}>`, so a list of 50 rows does
    // not carry 50 dormant modals — the whole reason the caller owns one sheet.
    if (reply === null) return null;

    const isArchived = reply.status === 'archived';
    const items: ActionSheetItem[] = [];

    if (!reply.is_unread) {
        items.push({
            key: 'mark-unread',
            label: 'Mark unread',
            icon: <MailOpen size={18} color={colors.foreground} />,
            onPress: () => onMarkUnread(reply.id),
        });
    }

    items.push(
        isArchived
            ? {
                  key: 'restore',
                  label: 'Restore',
                  icon: <RotateCcw size={18} color={colors.foreground} />,
                  onPress: () => onStatusChange(reply.id, 'live'),
              }
            : {
                  key: 'archive',
                  label: 'Archive',
                  icon: <Archive size={18} color={colors.foreground} />,
                  onPress: () => onStatusChange(reply.id, 'archived'),
              },
    );

    return (
        <ActionSheet
            visible
            onClose={onClose}
            title={reply.caller_label || reply.caller_uid || 'Voicemail'}
            items={items}
        />
    );
}
