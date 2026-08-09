import {
    MAX_EXTENSIONS,
    validateExtension,
    type ExtensionMap,
    type ExtensionProblem,
} from '@vox-pop/shared/types/voicemail';
import { Check, X } from 'lucide-react-native';
import React, { useState } from 'react';
import { Button } from '@/components/Button';
import { Input } from '@/components/Input';
import { useSetPromptExtension } from '@/hooks/use-call-routing';
import { useThemeColors } from '@/hooks/use-theme-colors';
import type { PromptItem } from '@/services/prompt-wire';
import { voicemailExtensionRows } from '@/services/voicemail-wire';
import { Text, View } from '@/tw';
import { HelpText } from './primitives';

/**
 * The keypad menu — one code per prompt, at `/settings/calls`.
 *
 * This is the `ivr` registry item. The menu it feeds has been live in
 * apps/telephony the whole time: `ivr-service.ts` fetches the owner's whole
 * routing in one call, says "For {title}, dial extension {digits}", gathers
 * `#`-terminated input and records the voicemail against whichever prompt was
 * dialed. What did not exist was any way to *assign* a code, so the map was
 * permanently empty and the menu was never spoken.
 *
 * **Editing model.** Each row holds a draft, and saving is explicit. The
 * obvious alternative — save on blur — is wrong for a numeric field on a
 * handset: the keyboard's dismiss gesture and a scroll both blur the input, so
 * a half-typed code would commit itself. `validateExtension` runs against the
 * draft as it changes, so the two mistakes with a server status of their own
 * (malformed, already taken) surface before a request rather than after one.
 */
export function KeypadExtensions({
    prompts,
    extensions,
}: {
    prompts: readonly PromptItem[];
    extensions: ExtensionMap;
}) {
    const rows = voicemailExtensionRows(prompts, extensions);

    if (rows.length === 0) {
        return <HelpText>Publish a prompt and you can give it a keypad code here.</HelpText>;
    }

    return (
        <View className="gap-4">
            {rows.map((row) => (
                <ExtensionRow
                    key={row.prompt.id}
                    prompt={row.prompt}
                    extension={row.extension}
                    extensions={extensions}
                />
            ))}

            <HelpText>
                {rows.length === 1
                    ? 'Callers hear the menu once you have more than one prompt to choose between — with a single prompt they simply reach it.'
                    : `Callers hear each prompt's code read out, and dial it followed by #. Up to ${MAX_EXTENSIONS} codes.`}
            </HelpText>
        </View>
    );
}

/** One prompt's code: title, a digits field, and explicit save/clear. */
function ExtensionRow({
    prompt,
    extension,
    extensions,
}: {
    prompt: PromptItem;
    extension: string | null;
    extensions: ExtensionMap;
}) {
    const colors = useThemeColors();
    const setExtension = useSetPromptExtension();
    const [draft, setDraft] = useState(extension ?? '');

    /**
     * The draft is seeded once, so a save landing elsewhere on the screen does
     * not stomp what is being typed here. It is re-seeded only when the SERVER's
     * value moves under us (a reassignment that stole this row's code), which
     * is the one case where the field would otherwise show a code this prompt
     * no longer holds.
     */
    const [lastServerValue, setLastServerValue] = useState(extension);
    if (extension !== lastServerValue) {
        setLastServerValue(extension);
        setDraft(extension ?? '');
    }

    const trimmed = draft.trim();
    const isDirty = trimmed !== (extension ?? '');
    const problem = trimmed === '' ? null : validateExtension(trimmed, prompt.id, extensions);
    const canSave = isDirty && trimmed !== '' && problem == null && !setExtension.isPending;

    function save(next: string | null) {
        setExtension.mutate(
            { promptId: prompt.id, extension: next },
            // Reset to what the server accepted; the row re-seeds from the
            // cache the mutation updates, so this only matters for a clear.
            { onSuccess: (result) => setDraft(result.extension ?? '') },
        );
    }

    return (
        <View className="gap-2">
            <View className="flex-row items-center gap-3">
                <View className="min-w-0 flex-1">
                    <Text className="text-sm text-foreground" numberOfLines={1}>
                        {prompt.title}
                    </Text>
                    {prompt.status === 'archived' ? (
                        <Text className="text-xs text-muted-foreground">Archived</Text>
                    ) : null}
                </View>

                <Input
                    accessibilityLabel={`Keypad code for ${prompt.title}`}
                    inputSize="sm"
                    className="w-24"
                    value={draft}
                    // Digits only, enforced at the keystroke rather than only at
                    // save: the field cannot hold something undialable.
                    onChangeText={(text) => setDraft(text.replace(/\D/g, '').slice(0, 6))}
                    placeholder="None"
                    keyboardType="number-pad"
                    testID={`extension-input-${prompt.id}`}
                />
            </View>

            {problem ? <Text className="text-xs text-destructive">{problemText(problem)}</Text> : null}

            {setExtension.isError && !problem ? (
                <Text className="text-xs text-destructive">
                    {setExtension.error instanceof Error && setExtension.error.message
                        ? setExtension.error.message
                        : 'Could not save that code.'}
                </Text>
            ) : null}

            {isDirty || extension ? (
                <View className="flex-row gap-2">
                    {isDirty && trimmed !== '' ? (
                        <Button
                            size="sm"
                            onPress={() => save(trimmed)}
                            disabled={!canSave}
                            icon={<Check color={colors.primaryForeground} size={14} />}
                        >
                            Save
                        </Button>
                    ) : null}
                    {extension ? (
                        <Button
                            size="sm"
                            variant="ghost"
                            onPress={() => save(null)}
                            disabled={setExtension.isPending}
                            icon={<X color={colors.destructive} size={14} />}
                            textClassName="text-destructive"
                        >
                            Remove
                        </Button>
                    ) : null}
                </View>
            ) : null}
        </View>
    );
}

function problemText(problem: ExtensionProblem): string {
    switch (problem) {
        case 'invalid-format':
            return 'Use 1–6 digits.';
        case 'taken':
            return 'Another prompt already answers to that code.';
        case 'too-many':
            return `You can have at most ${MAX_EXTENSIONS} codes.`;
    }
}
