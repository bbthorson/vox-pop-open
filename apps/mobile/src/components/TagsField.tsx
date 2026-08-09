import React, { useCallback, useState } from 'react';
import { Plus, X } from 'lucide-react-native';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, Text, View } from '@/tw';
import { Input } from './Input';

/** Matches `PersonNotesUpdateSchema.tags` — a longer tag is a 400. */
const MAX_TAG_LENGTH = 64;

interface TagsFieldProps {
    tags: readonly string[];
    /**
     * Called with the WHOLE next array, because that is what the endpoint takes:
     * `tags` is replace-the-array (only omitting it leaves it alone). A
     * per-tag callback would hide that and invite a lost update.
     */
    onChange: (tags: string[]) => void;
}

/**
 * Freeform tags on a person — the port of the tag block inside `apps/web`'s
 * `PersonDetailPanel`.
 *
 * Not a `Badge`: a badge is a label, and each of these carries a remove control
 * that needs its own touch target inside the pill. The chip is built here rather
 * than adding a `onRemove` prop to `Badge`, which every other badge in the app
 * would then have to ignore.
 *
 * The remove control gets a generous `hitSlop` — the glyph is 12px, well under
 * the 44px minimum, and the pill itself cannot grow without turning a row of
 * three tags into two rows.
 */
export function TagsField({ tags, onChange }: TagsFieldProps) {
    const [draft, setDraft] = useState('');
    const colors = useThemeColors();

    const add = useCallback(() => {
        const trimmed = draft.trim();
        // A duplicate re-submitted is a no-op rather than an array with two
        // copies — same as web.
        if (!trimmed || tags.includes(trimmed)) {
            setDraft('');
            return;
        }
        onChange([...tags, trimmed]);
        setDraft('');
    }, [draft, tags, onChange]);

    const remove = useCallback(
        (tag: string) => onChange(tags.filter((candidate) => candidate !== tag)),
        [tags, onChange],
    );

    return (
        <View className="gap-2">
            {tags.length > 0 && (
                <View className="flex-row flex-wrap gap-1.5">
                    {tags.map((tag) => (
                        <View
                            key={tag}
                            className="flex-row items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1"
                        >
                            <Text className="text-xs font-medium text-primary">{tag}</Text>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`Remove tag ${tag}`}
                                onPress={() => remove(tag)}
                                hitSlop={12}
                                testID={`person-tag-remove-${tag}`}
                            >
                                <X size={12} color={colors.primary} />
                            </Pressable>
                        </View>
                    ))}
                </View>
            )}
            <View className="flex-row items-center gap-2">
                <Input
                    inputSize="sm"
                    className="flex-1"
                    value={draft}
                    onChangeText={setDraft}
                    maxLength={MAX_TAG_LENGTH}
                    onSubmitEditing={add}
                    returnKeyType="done"
                    // Submitting must not dismiss the keyboard: adding tags is a
                    // repeated action, and re-opening it per tag is the whole
                    // friction this control is trying to avoid.
                    blurOnSubmit={false}
                    placeholder="Add tag…"
                    accessibilityLabel="Add tag"
                    autoCapitalize="none"
                    autoCorrect={false}
                    testID="person-tag-input"
                />
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Add tag"
                    accessibilityState={{ disabled: draft.trim().length === 0 }}
                    disabled={draft.trim().length === 0}
                    onPress={add}
                    hitSlop={8}
                    className="rounded-xl border border-input p-2 active:bg-accent/10"
                    testID="person-tag-add"
                >
                    <Plus
                        size={16}
                        color={draft.trim() ? colors.foreground : colors.mutedForeground}
                    />
                </Pressable>
            </View>
        </View>
    );
}
