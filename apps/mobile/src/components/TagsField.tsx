import React, { useCallback, useState } from 'react';
import { Plus, X } from 'lucide-react-native';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { addTag, MAX_TAGS, MAX_TAG_LENGTH, removeTag, tagRejectionMessage } from '@/lib/tags';
import { Pressable, Text, View } from '@/tw';
import { Input } from './Input';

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

    const [error, setError] = useState<string | null>(null);

    const add = useCallback(() => {
        // A blur with an empty box is the overwhelmingly common case (nothing
        // was being added), so it stays silent; `addTag` catches an empty
        // submit.
        if (draft.trim() === '') {
            setDraft('');
            setError(null);
            return;
        }
        const result = addTag(tags, draft);
        if (result.rejected) {
            // Announced rather than swallowed: a chip that simply fails to
            // appear reads as a broken button. The draft is kept so the user can
            // edit it into something acceptable instead of retyping it.
            setError(tagRejectionMessage(result.rejected, draft));
            return;
        }
        setDraft('');
        setError(null);
        onChange(result.tags);
    }, [draft, tags, onChange]);

    const remove = useCallback(
        (tag: string) => onChange(removeTag(tags, tag)),
        [tags, onChange],
    );

    const atLimit = tags.length >= MAX_TAGS;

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
                    onChangeText={(next) => {
                        setDraft(next);
                        // Cleared on edit so a stale "already on this contact"
                        // cannot sit under a box that now holds something else.
                        if (error) setError(null);
                    }}
                    // On a phone you abandon a half-typed tag by tapping
                    // elsewhere or hitting back, so blur has to commit or
                    // "trades" typed and not submitted silently vanishes. Same
                    // reasoning as `NotesField`'s unmount flush.
                    onBlur={add}
                    editable={!atLimit}
                    maxLength={MAX_TAG_LENGTH}
                    onSubmitEditing={add}
                    returnKeyType="done"
                    // Submitting must not dismiss the keyboard: adding tags is a
                    // repeated action, and re-opening it per tag is the whole
                    // friction this control is trying to avoid.
                    blurOnSubmit={false}
                    placeholder={atLimit ? `Limit of ${MAX_TAGS} tags reached` : 'Add tag…'}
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
            {error != null && (
                <Text accessibilityLiveRegion="polite" className="text-xs text-destructive">
                    {error}
                </Text>
            )}
        </View>
    );
}
