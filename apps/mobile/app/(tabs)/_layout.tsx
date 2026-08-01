import { Redirect, Tabs } from 'expo-router';
import { MessageSquareQuote, Settings, Users, Voicemail } from 'lucide-react-native';
import { useAuth } from '@/auth/AuthContext';
import { useUnreadCount } from '@/hooks/use-inbox';
import { useThemeColors } from '@/hooks/use-theme-colors';

/**
 * The four tabs that express the "phone + contacts replacement" paradigm:
 *   - Contacts: the self-grooming address book (main list + Attic).
 *   - Inbox:    voicemail — async messages captured by the § 2 pipeline.
 *   - Prompts:  the greeting callers hear, and its replies.
 *   - Settings: forwarding setup, screening allowlist, voicemail routing.
 *
 * Prompts sits beside Inbox rather than under Settings because the two are the
 * same object graph from opposite ends: a prompt is the question, the inbox is
 * the answers. Burying it in Settings would frame the greeting as configuration
 * rather than content.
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
            }}
        >
            <Tabs.Screen
                name="contacts"
                options={{
                    title: 'Contacts',
                    tabBarIcon: ({ color, size }) => <Users color={color} size={size} />,
                }}
            />
            <Tabs.Screen
                name="inbox"
                options={{
                    title: 'Inbox',
                    tabBarIcon: ({ color, size }) => <Voicemail color={color} size={size} />,
                    // `undefined` hides the badge entirely; 0 would render a "0".
                    tabBarBadge: unread > 0 ? unread : undefined,
                }}
            />
            <Tabs.Screen
                name="prompts"
                options={{
                    title: 'Prompts',
                    tabBarIcon: ({ color, size }) => <MessageSquareQuote color={color} size={size} />,
                }}
            />
            <Tabs.Screen
                name="settings"
                options={{
                    title: 'Settings',
                    tabBarIcon: ({ color, size }) => <Settings color={color} size={size} />,
                }}
            />
        </Tabs>
    );
}
