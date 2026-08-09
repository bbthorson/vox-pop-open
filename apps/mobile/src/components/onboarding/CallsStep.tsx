import { PhoneForwarded, Voicemail, MessageSquareText } from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import React from 'react';
import { Button } from '@/components/Button';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Text, View } from '@/tw';
import { StepShell } from './StepShell';

/**
 * Step 3 — what this app actually does, and the one action that makes it true.
 *
 * **Why a third step exists at all** (web has two). On web, finishing onboarding
 * drops you on a dashboard that shows you the product: prompts, replies, an
 * analytics strip. Here it drops you on an inbox that is empty and — this is the
 * part that matters — *stays* empty until calls are diverted into it. Nothing
 * about that screen says "your missed calls come here and callers hear your own
 * prompt instead of a beep" (spec § 2), and an empty list is the worst possible
 * place to learn it. So the step is not a welcome slide; it is the explanation
 * placed immediately next to the action it argues for.
 *
 * **Why the phone number is named here but not collected here.** Forwarding,
 * the discovery directory (§ 7) and voicemail↔reply identity all key on a
 * number, and AT-Proto sign-in means an account can have none — so it is
 * genuinely load-bearing, and saying nothing would be a lie of omission. But
 * putting an SMS round-trip in front of a user who has been in the app for
 * ninety seconds spends the most fragile moment in the funnel on a carrier
 * request that can fail for reasons neither of us controls. It would also front
 * a consent (directory enrolment) that they have no basis to answer yet.
 *
 * So this step *names* the number as the prerequisite and hands off to
 * `/settings/calls`, where `CallForwardingSetup` asks for it inside the wizard
 * that needs it — the number is the wizard's first field. Nothing is deferred
 * except the moment of asking, and the asking happens where it makes sense.
 */

const POINTS: ReadonlyArray<{ icon: LucideIcon; title: string; body: string }> = [
    {
        icon: PhoneForwarded,
        title: 'Calls you miss come here',
        body: 'Your phone rings as normal. Only the calls you do not pick up divert to Vox Pop.',
    },
    {
        icon: Voicemail,
        title: 'Your prompt answers them',
        body: 'Callers hear a question in your own voice instead of a beep, so they know what to leave.',
    },
    {
        icon: MessageSquareText,
        title: 'You get a message, not a missed call',
        body: 'It lands in your inbox as audio you can play, skim as text, and reply to.',
    },
];

export function CallsStep({
    onSetUpForwarding,
    onFinish,
}: {
    onSetUpForwarding: () => void;
    onFinish: () => void;
}) {
    const colors = useThemeColors();

    return (
        <StepShell
            title="How your inbox fills up"
            description="Vox Pop answers the calls you don't."
            footer={
                <>
                    <Button onPress={onSetUpForwarding} testID="onboarding-forwarding-button">
                        Set up call forwarding
                    </Button>
                    <Button variant="ghost" onPress={onFinish} testID="onboarding-finish-button">
                        Not now — go to my inbox
                    </Button>
                </>
            }
        >
            <View className="gap-5">
                {POINTS.map(({ icon: Icon, title, body }) => (
                    <View key={title} className="flex-row items-start gap-4">
                        <View className="rounded-xl bg-primary/10 p-2.5">
                            <Icon color={colors.primary} size={20} />
                        </View>
                        <View className="flex-1">
                            <Text className="text-base font-semibold text-foreground">{title}</Text>
                            <Text className="mt-0.5 text-sm text-muted-foreground">{body}</Text>
                        </View>
                    </View>
                ))}
            </View>

            <View className="rounded-xl border border-border p-4">
                <Text className="text-sm text-muted-foreground">
                    Forwarding needs your phone number — it is what ties a call to your inbox. Setup
                    asks for it and dials your carrier&apos;s code for you. Your number is used for
                    routing only and is never shown on your public page.
                </Text>
            </View>
        </StepShell>
    );
}
