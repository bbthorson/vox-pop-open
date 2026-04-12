import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator } from 'react-native';
import { CheckSquare, Archive, Trash2, X } from 'lucide-react-native';
import { colors, fonts, radius, spacing } from '../theme';

interface BulkActionBarProps {
  selectedCount: number;
  onMarkRead: () => void;
  onArchive: () => void;
  onDelete: () => void;
  onCancel: () => void;
  isLoading: boolean;
}

export function BulkActionBar({
  selectedCount,
  onMarkRead,
  onArchive,
  onDelete,
  onCancel,
  isLoading,
}: BulkActionBarProps) {
  if (isLoading) {
    return (
      <View style={styles.container}>
        <ActivityIndicator size="small" color={colors.white} />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.countSection}>
        <Text style={styles.countText}>{selectedCount} selected</Text>
      </View>

      <View style={styles.actions}>
        <TouchableOpacity style={styles.action} onPress={onMarkRead}>
          <CheckSquare size={18} color={colors.white} />
          <Text style={styles.actionText}>Read</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.action} onPress={onArchive}>
          <Archive size={18} color={colors.white} />
          <Text style={styles.actionText}>Archive</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.action} onPress={onDelete}>
          <Trash2 size={18} color={colors.white} />
          <Text style={styles.actionText}>Delete</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.cancelAction} onPress={onCancel}>
          <X size={18} color={colors.white} />
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: colors.foreground,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    paddingBottom: 28, // safe area
    elevation: 10,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
  },
  countSection: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  countText: {
    color: colors.white,
    fontSize: fonts.sm,
    fontWeight: '600',
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 6,
    paddingHorizontal: 8,
  },
  actionText: {
    color: colors.white,
    fontSize: fonts.xs,
    fontWeight: '500',
  },
  cancelAction: {
    padding: 6,
    marginLeft: 4,
  },
});
