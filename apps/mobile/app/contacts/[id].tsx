import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo } from 'react';
import { NotesField } from '@/components/NotesField';
import { Separator } from '@/components/Separator';
import { TagsField } from '@/components/TagsField';
import type { ContactRow } from '@/db';
import { useContactAnnotations } from '@/hooks/use-contact-annotations';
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
 * **Notes and tags appear here only for a contact with NO backend person.**
 * That is the one gap `/people/[uid]` cannot cover: it renders the audience
 * rollup, which is everyone who has *replied*, so a number in your address book
 * that has never called you has no entry there and nowhere to be annotated. For
 * those contacts the annotation is device-canonical (`contacts.notes` /
 * `contacts.tags`, migrations v5/v6) — there is no server-side person to attach
 * it to. The moment one is matched, `contacts.resolveTargetUid` moves both
 * fields into the CRM mirror, queues a `merge` that keeps whatever the account
 * already had, and this section gives way to a pointer at `/people/[uid]`.
 *
 * So the two surfaces still split exactly as the header above says — backend
 * CRM on `/people/[uid]`, device-canonical here — and the rule for which one
 * shows the field is simply which one owns it. `use-contact-annotations.ts` has
 * the storage table and the reasoning.
 *
 * The address-book row's long-press sheet writes the ScreeningRule ("screen this
 * caller"); this screen does not repeat it.
 *
 * TODO(phase-0/1): editable raw fields (name/number) rather than a read view;
 * relationship-score + cadence display.
 */
export default function ContactDetail() {
    const { id } = useLocalSearchParams<{ id: string }>();
    const router = useRouter();
    const contact = useMemo<ContactRow | null>(() => (id ? contacts.getById(id) : null), [id]);
    // Called before the early return below — hooks cannot sit behind one, and
    // the hook tolerates a null contact for exactly that reason.
    const annotations = useContactAnnotations(contact);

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

            <Separator />

            {contact.target_uid == null ? (
                <>
                    <View className="gap-2">
                        <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Notes
                        </Text>
                        {/* `key` on the contact id remounts the field when the
                            screen is reused for another contact, which is what
                            triggers its unmount flush — without it an edit
                            inside the debounce window is lost on the way out.
                            Same reason the voicemail screen keys on `reply.id`. */}
                        <NotesField
                            key={contact.id}
                            initialValue={annotations.notes}
                            onSave={annotations.saveNotes}
                            placeholder="Add private notes about this person…"
                            testID="contact-notes"
                        />
                    </View>

                    <View className="gap-2">
                        <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Tags
                        </Text>
                        <TagsField tags={annotations.tags} onChange={annotations.saveTags} />
                    </View>

                    {/* Said once, quietly. The annotation is saved and
                        searchable either way — this is about the backup
                        expectation, which is the part a user would otherwise
                        get wrong in the direction that loses data when they
                        change phones. */}
                    <Text className="text-xs text-muted-foreground">
                        Saved on this device. {contact.name || 'This contact'} isn&apos;t matched
                        to a Vox Pop account, so these don&apos;t sync yet — they will move
                        across on their own once they are.
                    </Text>
                </>
            ) : (
                <Pressable
                    accessibilityRole="button"
                    className="gap-1 rounded-xl border border-border p-4 active:bg-muted"
                    onPress={() => router.push(`/people/${contact.target_uid}`)}
                >
                    <Text className="text-base font-semibold text-foreground">
                        Notes, tags &amp; activity
                    </Text>
                    {/* Not duplicated here: once a contact has an account their
                        CRM state is backend-canonical, and two editors over one
                        record is how they end up disagreeing. */}
                    <Text className="text-xs text-muted-foreground">
                        This contact is on Vox Pop — their CRM lives on their person page.
                    </Text>
                </Pressable>
            )}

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
