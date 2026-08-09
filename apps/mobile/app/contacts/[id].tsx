import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo } from 'react';
import type { ContactRow } from '@/db';
import * as contacts from '@/services/contacts';
import { Pressable, ScrollView, Text, View } from '@/tw';

/**
 * Contact detail — read view + lifecycle actions (spec § 5).
 *
 * "Send to the Attic" = archive: hidden from the main list, never deleted, still
 * FTS-searchable. Blocking a caller is a SCREENING rule (§ 6), not a lifecycle
 * change — surfaced separately (TODO below), so the two never compete (§ 3).
 *
 * **Not superseded by `/people/[uid]`** — the earlier TODO here expected this
 * screen to be replaced by the BFF-backed person detail, and that turned out to
 * be the wrong read of the canonical split. The two coexist:
 *
 *   - this screen edits DEVICE-canonical raw contact fields and lifecycle, and
 *     is the only surface that can (raw PII is never canonical server-side, § 7);
 *   - `/people/[uid]` edits the BACKEND-canonical CRM enrichment — notes, tags,
 *     the viewer's label, identity merges — for someone who has actually replied.
 *
 * The name edited here is what the Relationships list renders for anyone it can
 * resolve to this contact (see `services/people-wire.ts`), which is the join that
 * keeps them from feeling like two apps.
 *
 * TODO(phase-0/1): editable raw fields (name/number) rather than a read view;
 * relationship-score + cadence display; a "screen this caller" action that
 * writes a ScreeningRule. Notes/tags moved to `/people/[uid]`, where their
 * canonical home is.
 */
export default function ContactDetail() {
    const { id } = useLocalSearchParams<{ id: string }>();
    const router = useRouter();
    const contact = useMemo<ContactRow | null>(() => (id ? contacts.getById(id) : null), [id]);

    if (!contact) {
        return (
            <View className="flex-1 bg-background">
                <Stack.Screen options={{ title: 'Contact' }} />
                <Text className="p-8 text-center text-muted-foreground">Contact not found.</Text>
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
        <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-6 p-6">
            <Stack.Screen options={{ title: contact.name || 'Contact' }} />

            <View className="items-center gap-2">
                <View className="h-22 w-22 items-center justify-center rounded-full bg-secondary">
                    <Text className="text-3xl font-bold text-primary">
                        {contact.name?.trim()?.[0]?.toUpperCase() ?? '?'}
                    </Text>
                </View>
                <Text className="text-2xl font-bold text-foreground">{contact.name || 'Unknown'}</Text>
                {contact.phone_e164 ? (
                    <Text className="text-base text-muted-foreground">{contact.phone_e164}</Text>
                ) : null}
                <Text className="text-sm capitalize text-muted-foreground">
                    {contact.lifecycle_status}
                </Text>
            </View>

            <Pressable
                accessibilityRole="button"
                className="items-center rounded-xl border border-border p-4"
                onPress={toggleArchive}
            >
                <Text className="text-base font-semibold text-foreground">
                    {isArchived ? 'Restore from the Attic' : 'Send to the Attic (archive)'}
                </Text>
            </Pressable>
        </ScrollView>
    );
}
