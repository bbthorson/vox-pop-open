import React, { useEffect, useRef } from 'react';
import { View, StyleSheet, Animated } from 'react-native';
import { colors, radius, spacing } from '../theme';

interface SkeletonLineProps {
  width?: number | string;
  height?: number;
  style?: object;
}

function SkeletonLine({ width = '100%', height = 14, style }: SkeletonLineProps) {
  const opacity = useRef(new Animated.Value(0.3)).current;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.7, duration: 800, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.3, duration: 800, useNativeDriver: true }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [opacity]);

  return (
    <Animated.View
      style={[
        styles.line,
        { width: width as number, height, opacity },
        style,
      ]}
    />
  );
}

/** Skeleton for a list item row (avatar + 2 text lines). */
export function SkeletonListItem() {
  return (
    <View style={styles.listItem}>
      <SkeletonLine width={46} height={46} style={styles.circle} />
      <View style={styles.listItemContent}>
        <SkeletonLine width="60%" height={16} />
        <SkeletonLine width="40%" height={12} style={{ marginTop: 6 }} />
      </View>
    </View>
  );
}

/** Skeleton for a reply row (text lines + audio bar). */
export function SkeletonReplyItem() {
  return (
    <View style={styles.replyItem}>
      <View style={styles.replyHeader}>
        <SkeletonLine width="35%" height={16} />
        <SkeletonLine width="20%" height={12} />
      </View>
      <SkeletonLine width="90%" height={12} style={{ marginTop: 8 }} />
      <SkeletonLine width="70%" height={12} style={{ marginTop: 4 }} />
      <View style={styles.replyAudio}>
        <SkeletonLine width={40} height={40} style={styles.circle} />
        <SkeletonLine width="70%" height={4} style={{ marginLeft: 12 }} />
      </View>
    </View>
  );
}

/** Skeleton for a prompt card row. */
export function SkeletonPromptItem() {
  return (
    <View style={styles.promptItem}>
      <SkeletonLine width="75%" height={16} />
      <SkeletonLine width="90%" height={12} style={{ marginTop: 8 }} />
      <View style={styles.promptMeta}>
        <SkeletonLine width="25%" height={12} />
        <SkeletonLine width="20%" height={12} />
      </View>
    </View>
  );
}

/** Renders N skeleton items. */
export function SkeletonList({ count = 5, type = 'list' }: { count?: number; type?: 'list' | 'reply' | 'prompt' }) {
  const Component = type === 'reply' ? SkeletonReplyItem : type === 'prompt' ? SkeletonPromptItem : SkeletonListItem;
  return (
    <View>
      {Array.from({ length: count }).map((_, i) => (
        <Component key={i} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  line: {
    backgroundColor: colors.border,
    borderRadius: radius.sm,
  },
  circle: {
    borderRadius: 999,
  },
  listItem: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
  },
  listItemContent: {
    flex: 1,
    marginLeft: 14,
  },
  replyItem: {
    padding: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
  },
  replyHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  replyAudio: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 12,
  },
  promptItem: {
    padding: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
  },
  promptMeta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 12,
  },
});
