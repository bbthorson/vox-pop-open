import type { PromptShareTarget } from '@vox-pop/shared/types/prompt-share';
import { Code2, Copy, Share2 } from 'lucide-react-native';
import React from 'react';
import { useThemeColors } from '@/hooks/use-theme-colors';
import {
    copyText,
    promptEmbedCode,
    promptPublicUrl,
    sharePromptLink,
    type ShareOutcome,
} from '@/lib/prompt-share';
import { ActionSheet, type ActionSheetItem } from './ActionSheet';
import { toast } from './Toast';

export interface SharePromptSheetProps {
    /** The prompt being shared. `null` keeps the sheet closed. */
    target: PromptShareTarget | null;
    onClose: () => void;
}

/**
 * "Share this prompt" — the mobile port of apps/web's `SharePromptDialog`.
 *
 * **Same three affordances, in the platform's idiom.** Web renders a modal
 * holding the link in a readonly input, a Share button, and a copyable embed
 * snippet — a layout that exists because a pointer can select text and a
 * desktop creator is plausibly pasting into a CMS. None of that reads on a
 * phone: there is a system share sheet that every app already knows how to
 * receive from, and no visible URL is worth the vertical space when the OS
 * sheet shows the destination anyway. So the same three actions arrive as an
 * {@link ActionSheet} from the bottom edge — see that component for why a
 * dropdown-shaped panel is the wrong thing under a thumb.
 *
 * **The embed snippet stays**, even though nobody pastes HTML from a handset.
 * It is on the clipboard, which syncs to a desktop on both major platforms, and
 * dropping it would make this the one surface where the two apps hand out
 * different things — the drift the shared builders exist to prevent.
 *
 * Every string comes from `@vox-pop/shared/types/prompt-share` via
 * `@/lib/prompt-share`, so a link shared from here and one shared from the
 * dashboard are byte-identical.
 */
export function SharePromptSheet({ target, onClose }: SharePromptSheetProps) {
    const colors = useThemeColors();

    // Hooks have run; a closed sheet renders nothing rather than a dormant
    // `<Modal visible={false}>` — matching `ReplyActionSheet`, so a list does
    // not carry one modal per row.
    if (target === null) return null;

    /**
     * Announce only what the user cannot already see.
     *
     * `shared` is self-evident (the OS sheet visibly did something) and
     * `dismissed` is a deliberate cancel — neither earns a toast. That leaves
     * the clipboard, which is otherwise silent, and outright failure.
     */
    function announce(outcome: ShareOutcome, copiedText: string) {
        if (outcome === 'copied') toast.success(copiedText);
        else if (outcome === 'error') toast.error('Could not share this prompt.');
    }

    async function run(action: () => Promise<ShareOutcome>, copiedText: string) {
        // Close first: the OS share sheet and our own modal cannot both be up,
        // and on Android a `Share.share` fired from inside a visible RN Modal
        // opens behind it.
        onClose();
        announce(await action(), copiedText);
    }

    const items: ActionSheetItem[] = [
        {
            key: 'share-link',
            label: 'Share link',
            icon: <Share2 size={18} color={colors.foreground} />,
            onPress: () => void run(() => sharePromptLink(target), 'Link copied'),
        },
        {
            key: 'copy-link',
            label: 'Copy link',
            icon: <Copy size={18} color={colors.foreground} />,
            onPress: () => void run(() => copyText(promptPublicUrl(target)), 'Link copied'),
        },
        {
            key: 'copy-embed',
            label: 'Copy embed code',
            icon: <Code2 size={18} color={colors.foreground} />,
            onPress: () =>
                void run(() => copyText(promptEmbedCode(target)), 'Embed code copied'),
        },
    ];

    return (
        <ActionSheet
            visible
            onClose={onClose}
            title={target.title?.trim() || 'Share this prompt'}
            items={items}
        />
    );
}
