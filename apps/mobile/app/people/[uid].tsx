import { atprotoProfileUrl } from '@vox-pop/shared/types/people';
import { formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { Linking } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import {
    BookUser,
    Calendar,
    Clock,
    GitMerge,
    MessageSquare,
    Phone,
    Users,
} from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { ActionSheet } from '@/components/ActionSheet';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { DisplayNameField } from '@/components/DisplayNameField';
import { EmptyState } from '@/components/EmptyState';
import { NotesField } from '@/components/NotesField';
import { Separator } from '@/components/Separator';
import { Skeleton } from '@/components/Skeleton';
import { TagsField } from '@/components/TagsField';
import type { InboxRow } from '@/db';
import {
    useMergePerson,
    usePeople,
    usePerson,
    usePersonActivity,
    usePersonNotes,
    useSavePersonDisplayName,
    useSavePersonNotes,
    useSavePersonTags,
} from '@/hooks/use-people';
import { usePrompts } from '@/hooks/use-prompts';
import { useThemeColors } from '@/hooks/use-theme-colors';
import {
    deviceName,
    personPhone,
    personAvatarUri,
    relationshipLabel,
    type PersonRow,
} from '@/services/people-wire';
import { Pressable, ScrollView, Text, View } from '@/tw';

/**
 * Person detail — the port of web's `PersonDetailPanel`, plus the identity-merge
 * affordance web does not have yet.
 *
 * Everything on this screen is keyed by the target's immutable uid
 * (`profile.id`), never the mutable handle: the CRM writes, the merge, and the
 * activity query all address a person by it, and a handle rename must not orphan
 * a creator's notes. Web keys its panel the same way but routes by handle, which
 * it can afford with the list permanently beside the detail; a pushed route has
 * to survive a cold start from a link.
 *
 * **Three sources on one screen**, which is the whole point of the tab:
 *   - the BFF's audience rollup (who they are, how much they have replied),
 *   - the device address book (what *you* call them — device-canonical, § 7),
 *   - the local `inbox_cache` (what they actually said).
 *
 * The activity timeline reads the cache rather than fetching, unlike web, which
 * over-fetches a page of the whole inbox and filters it to one author. See
 * `listCachedByCallers` for why that is a strict improvement here.
 */

/** How many recent voicemails the timeline shows. The all-time count is the rollup's. */
const ACTIVITY_LIMIT = 50;

export default function PersonDetail() {
    const { uid } = useLocalSearchParams<{ uid: string }>();
    const router = useRouter();
    const colors = useThemeColors();

    const { row, isLoading } = usePerson(uid);
    const { notes } = usePersonNotes(uid);

    const saveNotes = useSavePersonNotes();
    const saveDisplayName = useSavePersonDisplayName();
    const saveTags = useSavePersonTags();

    const handleSaveNotes = useCallback(
        (next: string) => saveNotes(uid!, next),
        [saveNotes, uid],
    );
    const handleSaveDisplayName = useCallback(
        (next: string) => saveDisplayName(uid!, next),
        [saveDisplayName, uid],
    );
    const handleSaveTags = useCallback(
        (next: string[]) => saveTags(uid!, next),
        [saveTags, uid],
    );

    if (isLoading && row == null) {
        return (
            <View className="flex-1 bg-background">
                <Stack.Screen options={{ headerShown: true, title: 'Person' }} />
                <View className="gap-4 p-6">
                    <Skeleton className="h-20 w-20 rounded-full" />
                    <Skeleton className="h-6 w-1/2" />
                    <Skeleton className="h-24 w-full rounded-xl" />
                    <Skeleton className="h-24 w-full rounded-xl" />
                </View>
            </View>
        );
    }

    if (row == null) {
        return (
            <View className="flex-1 bg-background">
                <Stack.Screen options={{ headerShown: true, title: 'Person' }} />
                <EmptyState
                    icon={Users}
                    title="Person not found"
                    // The realistic causes are recoverable and two of them are
                    // not errors at all (merged away; roster not loaded yet), so
                    // the copy says what to do rather than apologising.
                    description="They may have been merged into someone else, or the list hasn't loaded yet. Pull to refresh the Relationships tab and try again."
                    action={{ label: 'Back to relationships', onPress: () => router.back() }}
                />
            </View>
        );
    }

    const label = relationshipLabel(row);

    return (
        <View className="flex-1 bg-background">
            <Stack.Screen options={{ headerShown: true, title: label }} />
            <ScrollView contentContainerClassName="pb-12">
                <PersonHeader row={row} label={label} />

                <Section title="Contact info">
                    <ContactInfo row={row} />
                </Section>

                {/* The viewer's own label — private to them, and never written
                    to the target's profile. The address-book name is the
                    PLACEHOLDER rather than the value: pre-filling it would save
                    device-canonical PII to the server on the first blur. */}
                <Section title="Name">
                    <DisplayNameField
                        // Same remount contract as NotesField: without the key,
                        // navigating between two people would leave the previous
                        // one's text in the field.
                        key={`${row.person.profile.id}-name`}
                        initialValue={notes.displayName}
                        onSave={handleSaveDisplayName}
                        placeholder={
                            deviceName(row) || (row.person.profile.handle ? 'Call them something else…' : 'Who is this?')
                        }
                    />
                    {deviceName(row) !== '' && notes.displayName === '' && (
                        <View className="mt-2 flex-row items-center gap-1.5">
                            <BookUser size={12} color={colors.mutedForeground} />
                            <Text className="flex-1 text-xs text-muted-foreground">
                                Named “{deviceName(row)}” from your address book. That name stays on
                                this device.
                            </Text>
                        </View>
                    )}
                </Section>

                <Section title="Tags">
                    <TagsField tags={notes.tags} onChange={handleSaveTags} />
                </Section>

                <Section title="Notes">
                    <NotesField
                        key={`${row.person.profile.id}-notes`}
                        initialValue={notes.notes}
                        onSave={handleSaveNotes}
                        placeholder="Add private notes about this person…"
                        testID="person-notes"
                    />
                </Section>

                <Section title="Identity">
                    <MergeControl row={row} />
                </Section>

                <ActivityTimeline row={row} />
            </ScrollView>
        </View>
    );
}

/** Avatar, name, and the identifier the name is hiding. */
function PersonHeader({ row, label }: { row: PersonRow; label: string }) {
    const colors = useThemeColors();
    const { profile } = row.person;
    const phone = personPhone(row);
    const atproto = profile.bluesky;

    return (
        <View className="items-center gap-2 border-b border-border px-6 py-6">
            <Avatar uri={personAvatarUri(row)} name={label} size={80} />
            <Text className="text-xl font-semibold text-foreground">{label}</Text>
            {/* When the label is something the viewer (or their address book)
                chose, keep the account handle visible — otherwise there is no
                way to tell which account a renamed person actually is. */}
            {profile.handle != null && profile.handle !== '' && label !== profile.handle && (
                <Text className="text-sm text-muted-foreground">{profile.handle}</Text>
            )}
            {atproto != null && (
                <Pressable
                    onPress={() => void Linking.openURL(atprotoProfileUrl(atproto))}
                    accessibilityRole="link"
                    testID="person-atproto-link"
                >
                    <Text className="text-sm text-primary">@{atproto.handle} on Bluesky</Text>
                </Pressable>
            )}
            {(profile.handle == null || profile.handle === '') && phone != null && (
                <View className="flex-row items-center gap-1.5">
                    <Phone size={14} color={colors.mutedForeground} />
                    <Text className="text-sm text-muted-foreground">{phone}</Text>
                </View>
            )}
            {profile.bio != null && profile.bio !== '' && (
                <Text className="text-center text-sm text-muted-foreground">{profile.bio}</Text>
            )}
        </View>
    );
}

function ContactInfo({ row }: { row: PersonRow }) {
    const { person } = row;
    const phone = personPhone(row);

    return (
        <View className="gap-2.5">
            {phone != null && <InfoRow icon={Phone} label="Phone" value={phone} />}
            <InfoRow icon={Calendar} label="Joined" value={formatDate(person.profile.createdAt)} />
            <InfoRow
                icon={MessageSquare}
                label="Total replies"
                value={String(person.totalReplies)}
            />
            <InfoRow icon={Calendar} label="First contact" value={formatDate(person.firstReplyAt)} />
            <InfoRow
                icon={Clock}
                label="Last active"
                value={formatRelative(person.lastReplyDate) ?? 'Unknown'}
            />
            {row.device != null && (
                <InfoRow
                    icon={BookUser}
                    label="In your contacts"
                    value={row.device.name || row.device.phone_e164 || 'Yes'}
                />
            )}
        </View>
    );
}

function InfoRow({
    icon: Icon,
    label,
    value,
}: {
    icon: typeof Phone;
    label: string;
    value: string;
}) {
    const colors = useThemeColors();
    return (
        <View className="flex-row items-center gap-3">
            <Icon size={14} color={colors.mutedForeground} />
            <Text className="text-sm text-muted-foreground">{label}</Text>
            <Text className="flex-1 text-right text-sm font-medium text-foreground" numberOfLines={1}>
                {value}
            </Text>
        </View>
    );
}

/**
 * Identity merge — "these two are the same person".
 *
 * **The first consumer of `/people/merge-map` and `/people/{uid}/merge`.** Both
 * endpoints shipped with the People rework and no UI ever called them; web still
 * has no affordance, so there was nothing to match. The shape is chosen for the
 * case that actually produces duplicates today: the § 2 pipeline mints a `users/`
 * doc per caller *number*, so one person who calls from two phones — or who calls
 * once and later replies from a Bluesky account — is two rows with no way to say
 * so.
 *
 * The wording avoids "merge" in the button, because what the user is asserting is
 * a fact about a person, not a database operation.
 *
 * Confirmed rather than immediate: the BFF exposes no un-merge, so this is the
 * one write on the screen that cannot be taken back.
 */
function MergeControl({ row }: { row: PersonRow }) {
    const colors = useThemeColors();
    const { rows: allRows } = usePeople();
    const merge = useMergePerson();
    const [isPickerOpen, setPickerOpen] = useState(false);
    const [candidate, setCandidate] = useState<PersonRow | null>(null);

    const primaryUid = row.person.profile.id;
    const mergedCount = row.person.aliasUids.length;

    // Everyone else on the roster. Already-merged identities are gone from the
    // list by construction (they were collapsed into their primary), so no
    // filtering for them is needed beyond excluding this person.
    const candidates = useMemo(
        () => allRows.filter((other) => other.person.profile.id !== primaryUid),
        [allRows, primaryUid],
    );

    return (
        <View className="gap-3">
            {mergedCount > 0 && (
                <View className="flex-row items-center gap-2">
                    <GitMerge size={14} color={colors.mutedForeground} />
                    <Text className="flex-1 text-sm text-muted-foreground">
                        {mergedCount === 1
                            ? 'Includes 1 other identity you merged in.'
                            : `Includes ${mergedCount} other identities you merged in.`}
                    </Text>
                </View>
            )}
            <Text className="text-sm text-muted-foreground">
                If this person also reaches you from another number or account, merge them so their
                history is in one place.
            </Text>
            <Button
                variant="outline"
                size="sm"
                disabled={candidates.length === 0 || merge.isPending}
                isLoading={merge.isPending}
                onPress={() => setPickerOpen(true)}
                icon={<GitMerge size={14} color={colors.foreground} />}
                testID="person-merge"
            >
                {candidates.length === 0 ? 'Nobody else to merge' : 'Same person as…'}
            </Button>

            <ActionSheet
                visible={isPickerOpen}
                onClose={() => setPickerOpen(false)}
                title="Who is the same person?"
                // Roster order, which is most-recently-active first: a duplicate
                // identity is usually one you have just heard from, which is what
                // sent you looking for this control.
                //
                // `ActionSheet` closes itself before running the handler, so the
                // confirm dialog below is never a modal stacked on a modal.
                items={candidates.map((other) => ({
                    key: other.person.profile.id,
                    label: `${relationshipLabel(other)} · ${
                        other.person.totalReplies === 1
                            ? '1 reply'
                            : `${other.person.totalReplies} replies`
                    }`,
                    onPress: () => setCandidate(other),
                }))}
            />

            <ConfirmDialog
                visible={candidate != null}
                onCancel={() => setCandidate(null)}
                onConfirm={() => {
                    const alternate = candidate;
                    setCandidate(null);
                    if (alternate == null) return;
                    merge.mutate({
                        primaryUid,
                        alternateUid: alternate.person.profile.id,
                    });
                }}
                title="Same person?"
                description={
                    candidate == null
                        ? ''
                        : `${relationshipLabel(candidate)} will be folded into ${relationshipLabel(row)}: one row, with both histories and this person's notes. This can't be undone.`
                }
                confirmLabel="Merge"
                isLoading={merge.isPending}
                testID="person-merge-confirm"
            />
        </View>
    );
}

/** Recent voicemails from this person, straight out of `inbox_cache`. */
function ActivityTimeline({ row }: { row: PersonRow }) {
    const router = useRouter();
    const replies = usePersonActivity(row).slice(0, ACTIVITY_LIMIT);
    const { data: prompts } = usePrompts();

    const promptTitles = useMemo(() => {
        const map = new Map<string, string>();
        for (const prompt of prompts ?? []) map.set(prompt.id, prompt.title);
        return map;
    }, [prompts]);

    return (
        <View>
            <View className="flex-row items-center justify-between border-y border-border bg-muted/30 px-5 py-2.5">
                <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Recent activity
                </Text>
                <Text className="text-xs text-muted-foreground">{replies.length}</Text>
            </View>

            {replies.length === 0 ? (
                <View className="p-6">
                    <Text className="text-center text-sm text-muted-foreground">
                        {/* "Nothing cached", not "nothing happened" — the rollup
                            above may well say they have replied twenty times. */}
                        No voicemails from this person on this device yet.
                    </Text>
                </View>
            ) : (
                replies.map((reply) => (
                    <ActivityItem
                        key={reply.id}
                        reply={reply}
                        promptTitle={
                            reply.prompt_id != null
                                ? (promptTitles.get(reply.prompt_id) ?? 'Unknown prompt')
                                : 'Unknown prompt'
                        }
                        onPress={() => router.push(`/replies/${reply.id}`)}
                    />
                ))
            )}
        </View>
    );
}

function ActivityItem({
    reply,
    promptTitle,
    onPress,
}: {
    reply: InboxRow;
    promptTitle: string;
    onPress: () => void;
}) {
    const preview = reply.summary || reply.transcript;
    const when = formatRelative(reply.created_at);

    return (
        <Pressable
            accessibilityRole="button"
            onPress={onPress}
            className="border-b border-border/50 px-5 py-3 active:bg-accent/10"
            testID={`person-activity-${reply.id}`}
        >
            <View className="flex-row items-start justify-between gap-2">
                <Text className="flex-1 text-xs text-muted-foreground" numberOfLines={1}>
                    Re: <Text className="font-medium text-foreground/80">{promptTitle}</Text>
                </Text>
                {when != null && <Text className="text-xs text-muted-foreground">{when}</Text>}
            </View>
            {preview != null && preview !== '' && (
                <Text className="mt-1 text-sm text-muted-foreground" numberOfLines={2}>
                    {preview}
                </Text>
            )}
            {reply.is_unread === 1 && (
                <View className="mt-1.5 h-2 w-2 rounded-full bg-primary" accessibilityLabel="Unread" />
            )}
        </Pressable>
    );
}

/** A titled block, matching the section rhythm of web's detail pane. */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <View className="gap-3 px-5 py-4">
            <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {title}
            </Text>
            {children}
            <Separator className="mt-1" />
        </View>
    );
}

/**
 * A wire date as a short calendar date.
 *
 * Defensive coercion — the schema should reject a malformed timestamp at the
 * boundary, but `profile.createdAt` is a `TimestampSchema` value that survives JSON
 * as whatever the server serialized it to, and "Invalid Date" on screen is worse
 * than "Unknown".
 */
function formatDate(value: unknown): string {
    if (value == null) return 'Unknown';
    const date = value instanceof Date ? value : new Date(String(value));
    if (Number.isNaN(date.getTime())) return 'Unknown';
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
