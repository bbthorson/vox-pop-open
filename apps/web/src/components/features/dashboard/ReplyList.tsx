import React, { memo } from 'react';
import type { ReplyView } from 'shared/types/views';
import { ReplyListItem } from './ReplyListItem';

interface ReplyListProps {
    replies: ReplyView[];
    selectedReplyId?: string;
    playingId: string | null;
    onSelect: (reply: ReplyView) => void;
    onTogglePlay: (reply: ReplyView, e?: React.MouseEvent) => void;
    onStatusChange?: (replyId: string, status: 'live' | 'archived') => void;
    onMarkUnread?: (replyId: string) => void;
    isMultiSelectMode?: boolean;
    selectedIds?: Set<string>;
    onToggleCheck?: (id: string) => void;
    highlightText?: string;
}

export const ReplyList = memo(function ReplyList({
    replies,
    selectedReplyId,
    playingId,
    onSelect,
    onTogglePlay,
    onStatusChange,
    onMarkUnread,
    isMultiSelectMode,
    selectedIds,
    onToggleCheck,
    highlightText,
}: ReplyListProps) {
    return (
        <>
            {replies.map((reply, index) => (
                <ReplyListItem
                    key={reply.record.id}
                    reply={reply}
                    index={index}
                    isSelected={selectedReplyId === reply.record.id}
                    isPlaying={playingId === reply.record.id}
                    onSelect={onSelect}
                    onTogglePlay={onTogglePlay}
                    onStatusChange={onStatusChange}
                    onMarkUnread={onMarkUnread}
                    isMultiSelectMode={isMultiSelectMode}
                    isChecked={selectedIds?.has(reply.record.id)}
                    onToggleCheck={onToggleCheck}
                    highlightText={highlightText}
                />
            ))}
        </>
    );
});
