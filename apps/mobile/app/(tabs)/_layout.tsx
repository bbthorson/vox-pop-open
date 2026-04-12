import { Tabs, useRouter } from 'expo-router';
import { Mail, Users, Settings } from 'lucide-react-native';
import { TouchableOpacity } from 'react-native';
import { colors } from '../../src/theme';

function SettingsButton() {
    const router = useRouter();
    return (
        <TouchableOpacity onPress={() => router.push('/settings')} style={{ marginRight: 16 }}>
            <Settings size={22} color={colors.foreground} />
        </TouchableOpacity>
    );
}

export default function TabLayout() {
    return (
        <Tabs
            screenOptions={{
                tabBarActiveTintColor: colors.primary,
                tabBarInactiveTintColor: colors.mutedForeground,
                headerTintColor: colors.foreground,
                headerRight: () => <SettingsButton />,
            }}
        >
            <Tabs.Screen
                name="inbox"
                options={{
                    title: 'Inbox',
                    tabBarIcon: ({ color }) => <Mail size={24} color={color} />,
                }}
            />
            <Tabs.Screen
                name="people"
                options={{
                    title: 'People',
                    tabBarIcon: ({ color }) => <Users size={24} color={color} />,
                }}
            />
        </Tabs>
    );
}
