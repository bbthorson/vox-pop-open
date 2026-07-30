import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList } from 'react-native';
import type { ContactRow } from '@/db';
import { useThemeColors } from '@/hooks/use-theme-colors';
import * as contacts from '@/services/contacts';
import { Pressable, Text, TextInput, View } from '@/tw';

/**
 * Contacts tab — the main list (Attic excluded). Search spans the Attic too
 * (spec § 5), so archived contacts stay findable without cluttering the list.
 *
 * Reads are synchronous from local SQLite (device-canonical, § 3). This screen
 * queries directly for the skeleton; a `useContacts` hook with query-invalidation
 * on sync is Phase-0 polish.
 *
 * TODO(phase-5): this tab becomes Relationships, sourced from the BFF `/people`
 * endpoints. The local contacts table and service stay put, reserved for the
 * device-contacts import on the forward roadmap.
 * TODO(phase-0): reconnect surfacing (relationship-score/cadence "who to
 * reconnect with"), swipe-to-archive, and the expo-contacts import entry point.
 */
export default function ContactsScreen() {
    const router = useRouter();
    const [query, setQuery] = useState('');
    const colors = useThemeColors();

    const rows = useMemo<ContactRow[]>(
        () => (query.trim() ? contacts.search(query) : contacts.listMain()),
        [query],
    );

    return (
        <View className="flex-1 bg-background">
            <TextInput
                className="m-4 rounded-xl border border-border px-4 py-2 text-base text-foreground"
                value={query}
                onChangeText={setQuery}
                placeholder="Search contacts (includes the Attic)"
                placeholderTextColor={colors.mutedForeground}
            />
            <FlatList
                data={rows}
                keyExtractor={(c) => c.id}
                // Inset to clear the avatar column: p-4 + h-11 avatar + gap-4.
                ItemSeparatorComponent={() => <View className="ml-[76px] h-px bg-border" />}
                ListEmptyComponent={
                    <Text className="p-8 text-center text-base text-muted-foreground">
                        No contacts yet. Import your address book to seed your allowlist.
                    </Text>
                }
                renderItem={({ item }) => (
                    <Pressable
                        accessibilityRole="button"
                        className="flex-row items-center gap-4 p-4"
                        onPress={() => router.push(`/contacts/${item.id}`)}
                    >
                        <View className="h-11 w-11 items-center justify-center rounded-full bg-secondary">
                            <Text className="text-lg font-semibold text-primary">
                                {item.name?.trim()?.[0]?.toUpperCase() ?? '?'}
                            </Text>
                        </View>
                        <View className="flex-1">
                            <Text className="text-base font-semibold text-foreground">
                                {item.name || 'Unknown'}
                            </Text>
                            {item.phone_e164 ? (
                                <Text className="mt-0.5 text-sm text-muted-foreground">
                                    {item.phone_e164}
                                </Text>
                            ) : null}
                        </View>
                    </Pressable>
                )}
            />
        </View>
    );
}
