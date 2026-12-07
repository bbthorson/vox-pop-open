import { Shield, ShieldCheck, Trash2 } from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { randomUUID } from 'expo-crypto';
import { ActionSheet } from '@/components/ActionSheet';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState } from '@/components/EmptyState';
import { Input } from '@/components/Input';
import { SheetPicker } from '@/components/SheetPicker';
import { useAuth } from '@/auth/AuthContext';
import type { ScreeningRow } from '@/db';
import { useThemeColors } from '@/hooks/use-theme-colors';
import {
    buildRule,
    describeExpiry,
    EXPIRY_OPTIONS,
    type ExpiryChoice,
} from '@/lib/screening-form';
import * as screening from '@/services/screening';
import { sync } from '@/sync/engine';
import { ScrollView, Text, View, Pressable } from '@/tw';
import { Field, SettingsGroup } from './primitives';

/**
 * The screening allowlist — `/settings/screening` (spec § 6).
 *
 * Rules decide what telephony does with a caller: `allow` rings through,
 * `screen` goes straight to voicemail. Canonical home is the BFF; this screen
 * reads and writes the device cache (`services/screening.ts`), which queues each
 * change on the outbox, so adding a rule with no signal works and is delivered
 * when the connection returns. Evaluation happens server-side at call time, so
 * "Saved" here means durable, not yet live — the sync screen shows the queue.
 *
 * A time-boxed exception is an `allow` rule with an expiry: "let the plumber
 * through for a week". Lapsed rules stay listed (dimmed) until deleted, because
 * the row is still the server's row.
 */

const ACTION_OPTIONS = [
    { value: 'allow', label: 'Ring through' },
    { value: 'screen', label: 'Send to voicemail' },
] as const;

export function ScreeningAllowlistScreen() {
    const { user } = useAuth();
    const colors = useThemeColors();

    const [rules, setRules] = useState<ScreeningRow[]>(() => screening.listAll());
    const [now, setNow] = useState(() => Date.now());
    const refresh = useCallback(() => {
        setRules(screening.listAll());
        setNow(Date.now());
    }, []);

    // Pull once on open so rules made on another device (or the web) appear.
    // `sync` never rejects, and the screen may be gone by the time it resolves —
    // a stale setState on an unmounted screen is harmless but is guarded anyway.
    useEffect(() => {
        let live = true;
        void sync().then(() => {
            if (live) refresh();
        });
        return () => {
            live = false;
        };
    }, [refresh]);

    const [number, setNumber] = useState('');
    const [label, setLabel] = useState('');
    const [action, setAction] = useState<'allow' | 'screen'>('allow');
    const [expiry, setExpiry] = useState<ExpiryChoice>('never');
    const [error, setError] = useState<string | undefined>();

    const [selected, setSelected] = useState<ScreeningRow | null>(null);
    const [confirmDelete, setConfirmDelete] = useState<ScreeningRow | null>(null);

    const onAdd = () => {
        if (!user) return;
        const result = buildRule(
            { number, label, action, expiry },
            { id: randomUUID(), ownerId: user.uid, now: Date.now() },
        );
        if (!result.ok) {
            setError(result.error);
            return;
        }
        // One live rule per number: the BFF would happily store two, and the
        // newer one silently winning is a surprise to whoever wrote the older.
        const existing = rules.find((r) => r.e164 === result.rule.e164);
        screening.upsertRule(
            existing
                ? { ...result.rule, id: existing.id, created_at: existing.created_at }
                : result.rule,
        );
        setNumber('');
        setLabel('');
        setError(undefined);
        refresh();
    };

    const sheetItems = useMemo(() => {
        if (!selected) return [];
        const next = selected.action === 'allow' ? 'screen' : 'allow';
        return [
            {
                key: 'toggle',
                label: next === 'allow' ? 'Ring through instead' : 'Send to voicemail instead',
                onPress: () => {
                    screening.upsertRule({ ...selected, action: next, updated_at: Date.now() });
                    setSelected(null);
                    refresh();
                },
            },
            {
                key: 'delete',
                label: 'Delete rule',
                destructive: true,
                icon: <Trash2 size={18} color={colors.destructive} />,
                onPress: () => {
                    setConfirmDelete(selected);
                    setSelected(null);
                },
            },
        ];
    }, [selected, colors.destructive, refresh]);

    return (
        <ScrollView
            className="flex-1 bg-background"
            contentContainerClassName="gap-6 p-4 pb-12"
            keyboardShouldPersistTaps="handled"
        >
            <Text className="text-sm text-muted-foreground">
                Callers you ring through reach you as normal; everyone else can be sent to your
                voicemail. Changes sync in the background.
            </Text>

            <SettingsGroup title="Add a number" description="Use the full number, with country code if it is not a US number.">
                <Field label="Phone number" error={error}>
                    <Input
                        value={number}
                        onChangeText={setNumber}
                        keyboardType="phone-pad"
                        placeholder="+1 415 555 0123"
                        accessibilityLabel="Phone number"
                        testID="screening-number"
                    />
                </Field>
                <Field label="Label (optional)">
                    <Input
                        value={label}
                        onChangeText={setLabel}
                        placeholder="Mum, plumber…"
                        maxLength={120}
                        accessibilityLabel="Label"
                        testID="screening-label"
                    />
                </Field>
                <Field label="When they call">
                    <SheetPicker
                        accessibilityLabel="What happens when this number calls"
                        value={action}
                        onChange={(v) => setAction(v === 'screen' ? 'screen' : 'allow')}
                        options={ACTION_OPTIONS}
                    />
                </Field>
                <Field label="Duration">
                    <SheetPicker
                        accessibilityLabel="How long this rule lasts"
                        value={expiry}
                        onChange={(v) => setExpiry(EXPIRY_OPTIONS.find((o) => o.value === v)?.value ?? 'never')}
                        options={EXPIRY_OPTIONS}
                    />
                </Field>
                <Button onPress={onAdd} disabled={number.trim() === '' || !user} testID="screening-add">
                    Add rule
                </Button>
            </SettingsGroup>

            <SettingsGroup title="Your rules">
                {rules.length === 0 ? (
                    <EmptyState
                        icon={Shield}
                        title="No rules yet"
                        description="Add a number above. Unlisted callers follow your default screening."
                    />
                ) : (
                    rules.map((rule) => {
                        const expiryText = describeExpiry(rule.expires_at, now);
                        const lapsed = expiryText === 'Expired';
                        return (
                            <Pressable
                                key={rule.id}
                                onPress={() => setSelected(rule)}
                                accessibilityRole="button"
                                accessibilityLabel={`${rule.label ?? rule.e164}, ${
                                    rule.action === 'allow' ? 'rings through' : 'sent to voicemail'
                                }. Open actions`}
                                className={lapsed ? 'opacity-50' : undefined}
                                testID={`screening-rule-${rule.id}`}
                            >
                                <View className="flex-row items-center justify-between gap-3">
                                    <View className="min-w-0 flex-1 flex-row items-center gap-3">
                                        {rule.action === 'allow' ? (
                                            <ShieldCheck size={20} color={colors.primary} />
                                        ) : (
                                            <Shield size={20} color={colors.mutedForeground} />
                                        )}
                                        <View className="min-w-0 flex-1">
                                            <Text className="text-sm font-medium text-foreground" numberOfLines={1}>
                                                {rule.label ?? rule.e164}
                                            </Text>
                                            <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                                                {rule.label ? `${rule.e164} · ` : ''}
                                                {expiryText ?? 'Permanent'}
                                            </Text>
                                        </View>
                                    </View>
                                    <Badge variant={rule.action === 'allow' ? 'default' : 'secondary'}>
                                        {rule.action === 'allow' ? 'Rings through' : 'Voicemail'}
                                    </Badge>
                                </View>
                            </Pressable>
                        );
                    })
                )}
            </SettingsGroup>

            <ActionSheet
                visible={selected != null}
                onClose={() => setSelected(null)}
                title={selected?.label ?? selected?.e164}
                items={sheetItems}
            />
            <ConfirmDialog
                visible={confirmDelete != null}
                onCancel={() => setConfirmDelete(null)}
                onConfirm={() => {
                    if (confirmDelete) screening.removeRule(confirmDelete.id);
                    setConfirmDelete(null);
                    refresh();
                }}
                title="Delete this rule?"
                description="Calls from this number go back to your default screening."
                confirmLabel="Delete"
                destructive
            />
        </ScrollView>
    );
}
