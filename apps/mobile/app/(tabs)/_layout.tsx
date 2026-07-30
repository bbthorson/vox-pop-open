import { Redirect, Tabs } from 'expo-router';
import { Settings, Users, Voicemail } from 'lucide-react-native';
import { useAuth } from '@/auth/AuthContext';
import { useThemeColors } from '@/hooks/use-theme-colors';

/**
 * The three tabs that express the "phone + contacts replacement" paradigm:
 *   - Contacts: the self-grooming address book (main list + Attic).
 *   - Inbox:    voicemail — async messages captured by the § 2 pipeline.
 *   - Settings: forwarding setup, screening allowlist, voicemail routing.
 *
 * Guarded: an unauthenticated user is bounced to /login (defense in depth on top
 * of index.tsx, in case the tabs are reached via a deep link).
 */
export default function TabsLayout() {
    const { user, initializing } = useAuth();
    // react-navigation's tint options are color strings, so the tab bar reads
    // the generated palette rather than a className.
    const colors = useThemeColors();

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
