import { Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OnboardingFlow } from '@/components/onboarding/OnboardingFlow';
import { View } from '@/tw';

/**
 * First-run onboarding — `/onboarding`.
 *
 * Reached only from `app/index.tsx`, which decides via `useOnboardingGate`
 * whether a signed-in account needs it (see `services/onboarding-wire.ts` for
 * the rule and why it is not apps/web's handle-only check).
 *
 * **Header options, like every route outside `(tabs)`.** The root `Stack` sets
 * `headerShown: false`, so `settings.tsx` and `replies/[id].tsx` have to turn a
 * header back on to get a title and a back button. This screen declares the
 * options for the opposite reason — it wants no header, and it wants that
 * stated rather than inherited:
 *
 * - *No header.* The flow carries its own progress rail and its own Back
 *   button, and a navigation header on top of both would offer a second,
 *   different way back that skips the step machine entirely.
 * - *`gestureEnabled: false`.* iOS swipe-back would pop the whole flow off the
 *   stack from any step, landing on whatever the gate replaced — which for an
 *   account with no handle is a route that immediately sends them back here.
 *   Android's hardware back is handled inside the flow (`BackHandler`), which
 *   walks a step back instead.
 */
export default function OnboardingRoute() {
    const insets = useSafeAreaInsets();

    return (
        <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
            <Stack.Screen options={{ headerShown: false, gestureEnabled: false }} />
            <OnboardingFlow />
        </View>
    );
}
