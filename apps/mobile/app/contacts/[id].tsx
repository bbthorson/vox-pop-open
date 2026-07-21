import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { ContactRow } from '@/db';
import * as contacts from '@/services/contacts';
import { colors, fonts, radius, spacing } from '@/theme';

/**
 * Contact detail — read view + lifecycle actions (spec § 5).
 *
 * "Send to the Attic" = archive: hidden from the main list, never deleted, still
 * FTS-searchable. Blocking a caller is a SCREENING rule (§ 6), not a lifecycle
 * change — surfaced separately (TODO below), so the two never compete (§ 3).
 *
 * TODO(phase-0/1): editable notes/tags (NotesField keeper from git history) →
 * crm_enrichment_mirror + outbox; relationship-score + cadence display; a
 * "screen this caller" action that writes a ScreeningRule.
 */
export default function ContactDetail() {
    const { id } = useLocalSearchParams<{ id: string }>();
    const router = useRouter();
    const contact = useMemo<ContactRow | null>(() => (id ? contacts.getById(id) : null), [id]);

    if (!contact) {
        return (
            <View style={styles.screen}>
                <Stack.Screen options={{ title: 'Contact' }} />
                <Text style={styles.missing}>Contact not found.</Text>
            </View>
        );
    }

    const isArchived = contact.lifecycle_status === 'archived';

    function toggleArchive() {
        if (!contact) return;
        contacts.setLifecycle(contact.id, isArchived ? 'active' : 'archived');
        router.back();
    }

    return (
        <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
            <Stack.Screen options={{ title: contact.name || 'Contact' }} />

            <View style={styles.header}>
                <View style={styles.avatar}>
                    <Text style={styles.avatarText}>{contact.name?.trim()?.[0]?.toUpperCase() ?? '?'}</Text>
                </View>
                <Text style={styles.name}>{contact.name || 'Unknown'}</Text>
                {contact.phone_e164 ? <Text style={styles.phone}>{contact.phone_e164}</Text> : null}
                <Text style={styles.status}>{contact.lifecycle_status}</Text>
            </View>

            <Pressable style={styles.action} onPress={toggleArchive}>
                <Text style={styles.actionText}>
                    {isArchived ? 'Restore from the Attic' : 'Send to the Attic (archive)'}
                </Text>
            </Pressable>
        </ScrollView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.background },
    content: { padding: spacing.lg, gap: spacing.lg },
    header: { alignItems: 'center', gap: spacing.sm },
    avatar: {
        width: 88,
        height: 88,
        borderRadius: radius.full,
        backgroundColor: colors.secondary,
        alignItems: 'center',
        justifyContent: 'center',
    },
    avatarText: { fontSize: fonts['4xl'], fontWeight: '700', color: colors.primary },
    name: { fontSize: fonts['2xl'], fontWeight: '700', color: colors.foreground },
    phone: { fontSize: fonts.md, color: colors.mutedForeground },
    status: { fontSize: fonts.sm, color: colors.mutedForeground, textTransform: 'capitalize' },
    action: {
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.md,
        padding: spacing.md,
        alignItems: 'center',
    },
    actionText: { fontSize: fonts.md, color: colors.foreground, fontWeight: '600' },
    missing: { padding: spacing.xl, textAlign: 'center', color: colors.mutedForeground },
});
