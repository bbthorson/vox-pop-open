import { RELATIONSHIPS_TAB_LABEL } from '@vox-pop/shared/types/people';
import { Link, Redirect, Tabs } from 'expo-router';
import { MessageSquareQuote, Settings, Users, Voicemail } from 'lucide-react-native';
import { useAuth } from '@/auth/AuthContext';
import { useUnreadCount } from '@/hooks/use-inbox';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable } from '@/tw';

/**
 * Three content tabs, matching the web dashboard's Prompts · Inbox ·
 * Relationships:
 *   - Inbox:         voicemail — async messages captured by the § 2 pipeline.
 *   - Prompts:       the greeting callers hear, and its replies.
 *   - Relationships: the people behind the replies (still the local contacts
 *                    list; the BFF `/people` rewire is the next slice).
 *
 * Prompts sits beside Inbox because the two are the same object graph from
 * opposite ends: a prompt is the question, the inbox is the answers.
 *
 * Settings used to be a fourth tab and is now the gear in the header. The tab
 * bar is for the surfaces the app is *about*; settings is a place you visit and
 * leave. Web draws the same line — its settings sit in the `(focus)` group,
 * outside the workspace chrome.
 *
 * Tab ORDER deviates from web on purpose. Web leads with Prompts and lands on
 * Inbox, which a sidebar can do freely; a tab bar can't without an
 * `initialRouteName` that fights the convention that the landing surface is the
 * leftmost tab. So mobile leads with Inbox — same three surfaces, same names,
 * same default landing, ordered for the platform.
 *
 * Guarded: an unauthenticated user is bounced to /login (defense in depth on top
 * of index.tsx, in case the tabs are reached via a deep link).
 */
export default function TabsLayout() {
    const { user, initializing } = useAuth();
    // react-navigation's tint options are color strings, so the tab bar reads
    // the generated palette rather than a className.
    const colors = useThemeColors();
    // Mounting the feed query here (rather than only on the Inbox screen) is
    // what makes the badge correct on launch instead of after a first visit.
    // It shares a query key with the screen, so React Query dedupes it to one
    // request rather than fetching twice.
    const unread = useUnreadCount();
    // (The outbox trigger used to be mounted here as `useOutboxFlush`. It moved
    // to `useSyncTriggers` in the provider stack, which does the same
    // foreground flush plus the delta pull, the post-write kick and the backoff
    // retry — two AppState listeners racing over one queue was the alternative.)

    if (initializing) return null;
    if (!user) return <Redirect href="/login" />;

    return (
        <Tabs
            screenOptions={{
                headerShown: true,
                tabBarActiveTintColor: colors.primary,
                tabBarInactiveTintColor: colors.mutedForeground,
                tabBarStyle: { backgroundColor: colors.background, borderTopColor: colors.border },
                headerStyle: { backgroundColor: colors.background },
                headerTintColor: colors.foreground,
                // The gear rides on every tab's header rather than being set
                // per-screen, so settings is reachable from wherever you are.
                // `asChild` lets Link hand its navigation to the Pressable so
                // the icon gets a real touch target and a11y role.
                headerRight: () => (
                    <Link href="/settings" asChild>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Settings"
                            testID="header-settings"
                            hitSlop={12}
                            className="mr-4"
                        >
                            <Settings color={colors.foreground} size={22} />
                        </Pressable>
                    </Link>
                ),
            }}
        >
            <Tabs.Screen
                name="inbox"
                options={{
                    title: 'Inbox',
                    // Stable handle for Maestro: the header repeats the title text.
                    tabBarButtonTestID: 'tab-inbox',
                    tabBarIcon: ({ color, size }) => <Voicemail color={color} size={size} />,
                    // `undefined` hides the badge entirely; 0 would render a "0".
                    tabBarBadge: unread > 0 ? unread : undefined,
                }}
            />
            <Tabs.Screen
                name="prompts"
                options={{
                    title: 'Prompts',
                    // Stable handle for Maestro: the header repeats the title text.
                    tabBarButtonTestID: 'tab-prompts',
                    tabBarIcon: ({ color, size }) => <MessageSquareQuote color={color} size={size} />,
                }}
            />
            {/* Reads the BFF's `/people` audience rollup, named by the device
                address book where the two resolve to the same person. The
                address book itself keeps its own surface at `app/contacts/` —
                see `services/people-wire.ts` for why that split, and not a
                replacement. */}
            <Tabs.Screen
                name="relationships"
                options={{
                    title: RELATIONSHIPS_TAB_LABEL,
                    // Stable handle for Maestro: the header repeats the title text.
                    tabBarButtonTestID: 'tab-relationships',
                    tabBarIcon: ({ color, size }) => <Users color={color} size={size} />,
                }}
            />
        </Tabs>
    );
}
