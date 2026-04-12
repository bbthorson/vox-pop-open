import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TextInput, StyleSheet } from 'react-native';
import { Check } from 'lucide-react-native';
import { useDebounce } from '../hooks/useDebounce';
import { colors, fonts, radius, spacing } from '../theme';

interface NotesFieldProps {
  value: string;
  onSave: (notes: string) => Promise<void>;
  placeholder?: string;
}

/** Auto-saving notes field with save indicator. Debounces 1s before saving. */
export function NotesField({ value, onSave, placeholder = 'Add notes...' }: NotesFieldProps) {
  const [text, setText] = useState(value);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const debouncedText = useDebounce(text, 1000);
  const isInitial = useRef(true);

  // Sync external value changes
  useEffect(() => {
    setText(value);
  }, [value]);

  // Auto-save on debounced change
  useEffect(() => {
    if (isInitial.current) {
      isInitial.current = false;
      return;
    }
    if (debouncedText === value) return;

    setSaveState('saving');
    onSave(debouncedText)
      .then(() => {
        setSaveState('saved');
        setTimeout(() => setSaveState('idle'), 2000);
      })
      .catch(() => {
        setSaveState('idle');
      });
  }, [debouncedText]);

  return (
    <View style={styles.container}>
      <TextInput
        style={styles.input}
        value={text}
        onChangeText={setText}
        placeholder={placeholder}
        placeholderTextColor={colors.mutedForeground}
        multiline
        textAlignVertical="top"
      />
      {saveState !== 'idle' && (
        <View style={styles.indicator}>
          {saveState === 'saving' ? (
            <Text style={styles.indicatorText}>Saving...</Text>
          ) : (
            <View style={styles.savedRow}>
              <Check size={12} color={colors.success} />
              <Text style={[styles.indicatorText, { color: colors.success }]}>Saved</Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: spacing.sm,
  },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: 12,
    fontSize: fonts.sm,
    color: colors.foreground,
    minHeight: 80,
    backgroundColor: colors.background,
  },
  indicator: {
    marginTop: 4,
    alignItems: 'flex-end',
  },
  indicatorText: {
    fontSize: fonts.xs,
    color: colors.mutedForeground,
  },
  savedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
});
