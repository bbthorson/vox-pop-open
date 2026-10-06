import { Stack, useRouter } from 'expo-router';
import { BookUser, Download, Search as SearchIcon } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { FlatList } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { ActionSheet, type ActionSheetItem } from '@/components/ActionSheet';
import { useAuth } from '@/auth/AuthContext';
import { Button } from '@/components/Button';
import { Avatar } from '@/components/Avatar';
import { DashboardListRow } from '@/components/DashboardListRow';
import { EmptyState } from '@/components/EmptyState';
import { PanelHeader } from '@/components/PanelHeader';
import { PanelSearchInput } from '@/components/PanelSearchInput';
import { StatusBadge } from '@/components/StatusBadge';
import { toast } from '@/components/Toast';
import type { ContactRow } from '@/db';
import { summarizeImport } from '@/lib/contact-import';
import * as contacts from '@/services/contacts';
import { importDeviceContacts } from '@/services/contact-import';
import * as screening from '@/services/screening';
import { Text, View } from '@/tw';

/**
 * Address book — the device's own contacts (spec § 5).
 *
 * This was the Relationships *tab* until that tab was rewired onto the BFF's
 * `/people` endpoints. It did not go away with the rewire, and it is not a
 * lesser copy of that screen: the two answer different questions, and the split
 * is the canonical split in spec § 3 made visible.
 *
 *   - **Relationships** = people you have exchanged voice with. Backend-canonical
 *     (replies, recency, notes, tags, merges), and the tab you land on.
 *   - **The address book** (here) = every number you have, including the 1,900
 *     you have never heard from. DEVICE-canonical: raw contact PII is never
 *     canonical server-side (§ 7), so this list cannot be served from anywhere
 *     else, and it works with no network at all.
 *
 * What lives here because it is an address-book concept, not a relationship one:
 * **lifecycle + the Attic** (archived contacts hidden from the list, never
 * deleted, always FTS-searchable) and **search that spans the Attic**. Those are
 * `src/services/contacts.ts`, unchanged.
 *
 * The two surfaces are joined, not walled off: the Relationships list renders the
 * *device's* name for anyone it can resolve (see `services/people-wire.ts`), so
 * this screen is where that name is edited even though the other one shows it.
 *
 * Reads are synchronous from local SQLite — op-sqlite is JSI, so this costs
 * nothing on the render path and needs no query.
 *
 * The import button reads the OS address book into this table
 * (`services/contact-import.ts`). It only ever adds: a re-import never overwrites
 * a name or note you have edited here.
 *
 * Long-press a row for its secondary actions: send to the Attic (or restore),
 * and ring-through / voicemail rules for that number. A swipe gesture would be
 * the more native idiom, but it needs a `GestureHandlerRootView` at the app root
 * that nothing mounts today, so it is left until that can be verified on a device.
 *
 * TODO(phase-0): reconnect surfacing (relationship-score/cadence — "who to reconnect
 * with"), which arrives with the § 7 schema extension that computes the score.
 */
export default function AddressBookScreen() {
    const router = useRouter();
    const [query, setQuery] = useState('');
    // Bumped after an import so the memoised read below runs again; the rows
    // come from synchronous SQLite and nothing else would invalidate it.
    const [version, setVersion] = useState(0);
    const [importing, setImporting] = useState(false);
    const { user } = useAuth();
    // The row whose long-press sheet is open.
    const [actionsFor, setActionsFor] = useState<ContactRow | null>(null);

    const onImport = useCallback(async () => {
        setImporting(true);
        try {
            const outcome = await importDeviceContacts();
            if (outcome.status === 'denied') {
                toast.error('Allow contacts access in Settings to import your address book.');
            } else {
                toast.success(summarizeImport(outcome.plan));
                setVersion((v) => v + 1);
            }
        } catch (err) {
            console.warn('[contacts] import failed', err);
            toast.error('Could not import your contacts. Try again.');
        } finally {
            setImporting(false);
        }
    }, []);

    // `search` spans the Attic on purpose (§ 5) — an archived contact stays
    // findable without cluttering the list. `listMain` excludes it.
    const rows = useMemo<ContactRow[]>(
        () => (query.trim() ? contacts.search(query) : contacts.listMain()),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` is the invalidation signal
        [query, version],
    );

    const sheetItems = useMemo<ActionSheetItem[]>(() => {
        const contact = actionsFor;
        if (!contact) return [];
        const close = () => {
            setActionsFor(null);
            setVersion((v) => v + 1);
        };
        const archived = contact.lifecycle_status === 'archived';
        const items: ActionSheetItem[] = [
            {
                key: 'lifecycle',
                label: archived ? 'Restore from the Attic' : 'Send to the Attic',
                onPress: () => {
                    contacts.setLifecycle(contact.id, archived ? 'active' : 'archived');
                    close();
                },
            },
        ];
        // Screening is keyed by number, so a contact with none has nothing to
        // write a rule against — and the user's decision is theirs to make from
        // the number, not from a guess at one.
        if (contact.phone_e164 && user) {
            const { phone_e164: e164, name } = contact;
            const label = name || null;
            const apply = (action: 'allow' | 'screen') => () => {
                screening.setActionForNumber(user.uid, e164, label, action, randomUUID());
                toast.success(
                    action === 'allow' ? 'This caller will ring through.' : 'This caller will go to voicemail.',
                );
                close();
            };
            items.push(
                { key: 'allow', label: 'Always ring through', onPress: apply('allow') },
                { key: 'screen', label: 'Send calls to voicemail', onPress: apply('screen') },
            );
        }
        return items;
    }, [actionsFor, user]);

    const renderItem = useCallback(
        ({ item }: { item: ContactRow }) => {
            const isArchived = item.lifecycle_status === 'archived';
            return (
                <DashboardListRow
                    // Dimmed like an archived voicemail: an Attic row is only on
                    // screen because a search asked for it.
                    emphasis={isArchived ? 'subtle' : 'default'}
                    onSelect={() => router.push(`/contacts/${item.id}`)}
                    onLongPress={() => setActionsFor(item)}
                    leftSlot={<Avatar uri={item.avatar_uri} name={item.name} size={40} />}
                    title={item.name || 'Unknown'}
                    titleBadges={isArchived ? <StatusBadge status="archived" /> : undefined}
                    metaLine={
                        item.phone_e164 != null ? (
                            <Text className="text-sm text-muted-foreground">{item.phone_e164}</Text>
                        ) : undefined
                    }
                    testID={`contact-row-${item.id}`}
                />
            );
        },
        [router],
    );

    return (
        <View className="flex-1 bg-background">
            {/* The root Stack renders no header (`headerShown: false`), so the
                title and the back affordance are this screen's own — same
                arrangement as `/replies/[id]`. */}
            <Stack.Screen options={{ headerShown: true, title: 'Address book' }} />
            {/* The field stays open here, where the tab screens collapse theirs
                to a magnifier. Collapsing buys width back for a title and the
                filter pickers; this bar has neither, so the same move would
                leave a row holding one small icon and hide the only thing the
                screen's chrome does. */}
            <PanelHeader
                left={
                    <PanelSearchInput
                        value={query}
                        onChange={setQuery}
                        placeholder="Search contacts and the Attic…"
                        accessibilityLabel="Search contacts, including the Attic"
                    />
                }
                right={
                    <Button
                        variant="ghost"
                        size="sm"
                        onPress={() => void onImport()}
                        isLoading={importing}
                        icon={<Download size={16} />}
                        accessibilityLabel="Import contacts from this device"
                        testID="import-contacts"
                    >
                        Import
                    </Button>
                }
            />
            <FlatList
                data={rows}
                keyExtractor={(contact) => contact.id}
                renderItem={renderItem}
                ListEmptyComponent={
                    <EmptyState
                        icon={query ? SearchIcon : BookUser}
                        title={query ? 'No matches' : 'No contacts yet'}
                        description={
                            query
                                ? 'Search covers the Attic too, so an archived contact would have shown up here.'
                                : 'Import your address book to put names on incoming voicemails.'
                        }
                        action={query ? undefined : { label: 'Import contacts', onPress: () => void onImport() }}
                    />
                }
                // No pull-to-refresh: there is nothing to refresh against. This
                // device IS the source of truth for these rows.
            />
            <ActionSheet
                visible={actionsFor != null}
                onClose={() => setActionsFor(null)}
                title={actionsFor?.name || actionsFor?.phone_e164 || 'Contact'}
                items={sheetItems}
            />
        </View>
    );
}
