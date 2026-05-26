import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
} from 'react-native';
import { Archive, Trash2, RotateCcw, MoreVertical, Check, TrendingUp } from 'lucide-react-native';
import type { ReplyView } from '@vox-pop/shared';
import AudioPlayer from './AudioPlayer';
import { colors, fonts, radius, spacing } from '../theme';
import { getEngagementScoreColor } from '../lib/engagement';
import { getAudioProxyUrl } from '../lib/api-client';

interface ReplyListItemProps {
  reply: ReplyView;
  onStatusChange: (replyId: string, status: string) => void;
  onPlaybackComplete: (reply: ReplyView) => void;
  onPress?: (reply: ReplyView) => void;
  isSelected?: boolean;
  multiSelectMode?: boolean;
  onToggleSelect?: (replyId: string) => void;
  onLongPress?: (replyId: string) => void;
  searchQuery?: string;
}

export function ReplyListItem({
  reply,
  onStatusChange,
  onPlaybackComplete,
  onPress,
  isSelected,
  multiSelectMode,
  onToggleSelect,
  onLongPress,
  searchQuery,
}: ReplyListItemProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const isArchived = reply.record.status === 'archived';

  const formatDate = (date: unknown) => {
    if (date instanceof Date) return date.toLocaleDateString();
    if (typeof date === 'string') return new Date(date).toLocaleDateString();
    return '';
  };

  const handlePress = useCallback(() => {
    if (multiSelectMode && onToggleSelect) {
      onToggleSelect(reply.record.id);
    } else {
      onPress?.(reply);
    }
  }, [multiSelectMode, onToggleSelect, onPress, reply]);

  const handleLongPress = useCallback(() => {
    onLongPress?.(reply.record.id);
  }, [onLongPress, reply.record.id]);

  const handleArchive = useCallback(() => {
    setMenuOpen(false);
    onStatusChange(reply.record.id, 'archived');
  }, [onStatusChange, reply.record.id]);

  const handleRestore = useCallback(() => {
    setMenuOpen(false);
    onStatusChange(reply.record.id, 'live');
  }, [onStatusChange, reply.record.id]);

  const handleDelete = useCallback(() => {
    setMenuOpen(false);
    Alert.alert('Delete Reply', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => onStatusChange(reply.record.id, 'deleted'),
      },
    ]);
  }, [onStatusChange, reply.record.id]);

  // Highlight search matches in transcription
  const renderTranscription = () => {
    const text = reply.transcription;
    if (!text) return null;

    if (!searchQuery) {
      return (
        <Text style={styles.transcription} numberOfLines={3}>
          {text}
        </Text>
      );
    }

    const idx = text.toLowerCase().indexOf(searchQuery.toLowerCase());
    if (idx === -1) {
      return (
        <Text style={styles.transcription} numberOfLines={3}>
          {text}
        </Text>
      );
    }

    return (
      <Text style={styles.transcription} numberOfLines={3}>
        {text.slice(0, idx)}
        <Text style={styles.highlight}>
          {text.slice(idx, idx + searchQuery.length)}
        </Text>
        {text.slice(idx + searchQuery.length)}
      </Text>
    );
  };

  return (
    <TouchableOpacity
      style={[
        styles.container,
        !reply.isRead && styles.unread,
        isArchived && styles.archived,
        isSelected && styles.selected,
      ]}
      onPress={handlePress}
      onLongPress={handleLongPress}
      delayLongPress={400}
      activeOpacity={multiSelectMode ? 0.7 : 1}
    >
      {/* Selection checkbox or unread dot */}
      <View style={styles.indicator}>
        {multiSelectMode ? (
          <View style={[styles.checkbox, isSelected && styles.checkboxChecked]}>
            {isSelected && <Check size={14} color={colors.white} strokeWidth={3} />}
          </View>
        ) : (
          !reply.isRead && <View style={styles.unreadDot} />
        )}
      </View>

      <View style={styles.content}>
        <View style={styles.header}>
          <View style={styles.authorRow}>
            <Text style={[styles.authorName, !reply.isRead && styles.authorNameUnread]}>
              {reply.author?.displayName || 'Unknown'}
            </Text>
            {reply.engagementScore != null && (() => {
              const scoreColor = getEngagementScoreColor(reply.engagementScore);
              return (
                <View style={[styles.scoreBadge, { backgroundColor: scoreColor.bg }]}>
                  <TrendingUp size={10} color={scoreColor.text} />
                  <Text style={[styles.scoreText, { color: scoreColor.text }]}>{reply.engagementScore}</Text>
                </View>
              );
            })()}
          </View>
          <View style={styles.headerRight}>
            {isArchived && (
              <View style={styles.archivedBadge}>
                <Text style={styles.archivedBadgeText}>Archived</Text>
              </View>
            )}
            {reply.aiStatus === 'skipped_too_short' && (
              <View style={styles.archivedBadge}>
                <Text style={styles.archivedBadgeText}>
                  {typeof reply.duration === 'number'
                    ? `Too short · ${reply.duration.toFixed(1)}s`
                    : 'Too short'}
                </Text>
              </View>
            )}
            <Text style={styles.date}>{formatDate(reply.record.createdAt)}</Text>
            <TouchableOpacity
              onPress={() => setMenuOpen(!menuOpen)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={styles.menuButton}
            >
              <MoreVertical size={16} color={colors.mutedForeground} />
            </TouchableOpacity>
          </View>
        </View>

        {renderTranscription()}

        {reply.record.audioUrl && (
          <AudioPlayer
            uri={getAudioProxyUrl(reply.enhancedAudioUrl || reply.record.audioUrl)}
            duration={reply.duration ? reply.duration * 1000 : undefined}
            peaks={reply.record.waveformPeaks}
            onPlaybackComplete={() => onPlaybackComplete(reply)}
          />
        )}
      </View>

      {/* Action menu dropdown */}
      {menuOpen && (
        <View style={styles.menu}>
          {isArchived ? (
            <TouchableOpacity style={styles.menuItem} onPress={handleRestore}>
              <RotateCcw size={16} color={colors.foreground} />
              <Text style={styles.menuItemText}>Restore</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity style={styles.menuItem} onPress={handleArchive}>
              <Archive size={16} color={colors.foreground} />
              <Text style={styles.menuItemText}>Archive</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={styles.menuItem} onPress={handleDelete}>
            <Trash2 size={16} color={colors.destructive} />
            <Text style={[styles.menuItemText, { color: colors.destructive }]}>Delete</Text>
          </TouchableOpacity>
        </View>
      )}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    padding: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
    backgroundColor: colors.background,
  },
  unread: {
    backgroundColor: colors.highlight,
  },
  archived: {
    opacity: 0.6,
  },
  selected: {
    backgroundColor: '#EBF5FF',
  },
  indicator: {
    width: 24,
    justifyContent: 'flex-start',
    alignItems: 'center',
    paddingTop: 4,
  },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.primary,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 4,
    borderWidth: 2,
    borderColor: colors.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  checkboxChecked: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  content: {
    flex: 1,
    marginLeft: spacing.sm,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  authorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: 6,
  },
  authorName: {
    fontSize: fonts.md,
    fontWeight: '500',
    color: colors.foreground,
  },
  scoreBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: colors.secondary,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: radius.sm,
  },
  scoreText: {
    fontSize: fonts.xs,
    fontWeight: '600',
    color: colors.primary,
  },
  authorNameUnread: {
    fontWeight: '700',
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  archivedBadge: {
    backgroundColor: colors.muted,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.sm,
  },
  archivedBadgeText: {
    fontSize: fonts.xs,
    color: colors.mutedForeground,
  },
  date: {
    fontSize: fonts.xs,
    color: colors.mutedForeground,
  },
  menuButton: {
    padding: 4,
  },
  transcription: {
    fontSize: fonts.sm,
    color: colors.mutedForeground,
    marginBottom: 6,
    lineHeight: 20,
  },
  highlight: {
    backgroundColor: '#FEF08A',
    color: colors.foreground,
  },
  menu: {
    position: 'absolute',
    top: 40,
    right: spacing.md,
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 4,
    minWidth: 140,
    zIndex: 50,
    elevation: 8,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  menuItemText: {
    fontSize: fonts.sm,
    color: colors.foreground,
  },
});
