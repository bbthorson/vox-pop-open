import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { ContactRow } from '@/db';
import * as contacts from '@/services/contacts';
import { colors, fonts, radius, spacing } from '@/theme';

/**
 * Contacts tab — the main list (Attic excluded). Search spans the Attic too
 * (spec § 5), so archived contacts stay findable without cluttering the list.
 *
 * Reads are synchronous from local SQLite (device-canonical, § 3). This screen
 * queries directly for the skeleton; a `useContacts` hook with query-invalidation
 * on sync is Phase-0 polish.
 *
 * TODO(phase-0): reconnect surfacing (relationship-score/cadence "who to
 * reconnect with"), swipe-to-archive, and the expo-contacts import entry point.
 */
export default function ContactsScreen() {
    const router = useRouter();
    const [query, setQuery] = useState('');

    const rows = useMemo<ContactRow[]>(
        () => (query.trim() ? contacts.search(query) : contacts.listMain()),
        [query],
    );

    return (
        <View style={styles.screen}>
            <TextInput
                style={styles.search}
                value={query}
                onChangeText={setQuery}
                placeholder="Search contacts (includes the Attic)"
                placeholderTextColor={colors.mutedForeground}
            />
            <FlatList
                data={rows}
                keyExtractor={(c) => c.id}
                ItemSeparatorComponent={() => <View style={styles.sep} />}
                ListEmptyComponent={
                    <Text style={styles.empty}>
                        No contacts yet. Import your address book to seed your allowlist.
                    </Text>
                }
                renderItem={({ item }) => (
                    <Pressable style={styles.row} onPress={() => router.push(`/contacts/${item.id}`)}>
                        <View style={styles.avatar}>
                            <Text style={styles.avatarText}>
                                {item.name?.trim()?.[0]?.toUpperCase() ?? '?'}
                            </Text>
                        </View>
                        <View style={styles.rowBody}>
                            <Text style={styles.name}>{item.name || 'Unknown'}</Text>
                            {item.phone_e164 ? <Text style={styles.phone}>{item.phone_e164}</Text> : null}
                        </View>
                    </Pressable>
                )}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.background },
    search: {
        margin: spacing.md,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.md,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.sm,
        fontSize: fonts.md,
        color: colors.foreground,
    },
    row: { flexDirection: 'row', alignItems: 'center', padding: spacing.md, gap: spacing.md },
    rowBody: { flex: 1 },
    avatar: {
        width: 44,
        height: 44,
        borderRadius: radius.full,
        backgroundColor: colors.secondary,
        alignItems: 'center',
        justifyContent: 'center',
    },
    avatarText: { fontSize: fonts.lg, fontWeight: '600', color: colors.primary },
    name: { fontSize: fonts.md, fontWeight: '600', color: colors.foreground },
    phone: { fontSize: fonts.sm, color: colors.mutedForeground, marginTop: 2 },
    sep: { height: 1, backgroundColor: colors.borderLight, marginLeft: spacing.md + 44 + spacing.md },
    empty: { padding: spacing.xl, textAlign: 'center', color: colors.mutedForeground, fontSize: fonts.md },
});
