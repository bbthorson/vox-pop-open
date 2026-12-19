import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { searchHandles, type HandleSuggestion } from '@/auth/atproto-handoff';
import { getLastAccount, signInWithAtproto, type LastAccount } from '@/auth/atproto-login';
import { Avatar } from '@/components/Avatar';
import { devLogin } from '@/auth/dev-login';
import { Button } from '@/components/Button';
import { Separator } from '@/components/Separator';
import { DEV_LOGIN_CONFIGURED } from '@/config/dev';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, Text, TextInput, View } from '@/tw';

/**
 * Sign-in screen.
 *
 * **AT Protocol OAuth is the only sign-in method.** The Phase-0 scaffold
 * shipped phone-first, then inverted to AT-Proto-primary with phone OTP behind
 * a `__DEV__` disclosure (the 2026-07-31 entry in
 * `specs/future/mobile-app.md` § 12); phone sign-in has now been removed
 * entirely.
 *
 * A number is still what missed-call forwarding is keyed on, what the discovery
 * directory hashes, and what ties a voicemail to a later reply — an account
 * acquires one afterwards, from Settings (`LinkPhoneCard` → `linkPhone` on
 * AuthContext), which now runs on the BFF's Twilio Verify endpoints.
 *
 * The discovery-directory opt-in is a SEPARATE consent surfaced at
 * verification (spec § 7) — do not enrol silently.
 */
const TYPEAHEAD_DEBOUNCE_MS = 150;

/**
 * Accounts matching what is typed, from Bluesky's public AppView, as on
 * apps/web's sign-in widget. Debounced, and each keystroke aborts the last
 * lookup so a slow answer cannot overwrite a newer one. Paused while `enabled`
 * is false: after a pick, the field holds the picked handle and searching it
 * again would only pop the list back open.
 */
function useHandleTypeahead(query: string, enabled: boolean): HandleSuggestion[] {
    // The last answer stays up while the next lookup runs, so the list does not
    // flicker on every keystroke; aborting is what keeps a stale answer out.
    // Hidden by derivation rather than cleared, so the effect sets no state.
    const [found, setFound] = useState<HandleSuggestion[]>([]);
    const active = enabled && query.trim().length >= 2;
    useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        const timer = setTimeout(() => {
            void searchHandles(query, { signal: controller.signal }).then((suggestions) => {
                if (!controller.signal.aborted) setFound(suggestions);
            });
        }, TYPEAHEAD_DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [query, active]);
    return active ? found : [];
}

/** One account row: avatar, name, handle. Used for suggestions and the remembered account. */
function AccountRow({
    account,
    onPress,
    disabled,
    testID,
}: {
    account: LastAccount;
    onPress: () => void;
    disabled: boolean;
    testID?: string;
}) {
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Sign in as ${account.handle}`}
            className="flex-row items-center gap-3 px-4 py-3 active:bg-muted disabled:opacity-60"
            disabled={disabled}
            onPress={onPress}
            testID={testID}
        >
            <Avatar uri={account.avatar} name={account.displayName ?? account.handle} size={32} />
            <View className="flex-1">
                {account.displayName ? (
                    <Text className="text-base font-medium text-foreground" numberOfLines={1}>
                        {account.displayName}
                    </Text>
                ) : null}
                <Text className="text-sm text-muted-foreground" numberOfLines={1}>
                    @{account.handle}
                </Text>
            </View>
        </Pressable>
    );
}

export default function Login() {
    const router = useRouter();
    const params = useLocalSearchParams<{ error?: string | string[] }>();
    const callbackError = Array.isArray(params.error) ? params.error[0] : params.error;
    // `placeholderTextColor` and ActivityIndicator's `color` take color strings,
    // not classNames — the two props on this screen that read the palette in JS.
    const colors = useThemeColors();

    const [handle, setHandle] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const displayedError = error ?? callbackError ?? null;
    // False once a suggestion is picked, until the user edits the field again.
    const [searching, setSearching] = useState(true);
    const suggestions = useHandleTypeahead(handle, searching && !busy);
    const [lastAccount, setLastAccount] = useState<LastAccount | null>(null);

    useEffect(() => {
        let active = true;
        void getLastAccount().then((account) => {
            if (active) setLastAccount(account);
        });
        return () => {
            active = false;
        };
    }, []);

    /**
     * Every sign-in path lands here. `router.replace` is explicit rather than
     * left to the auth listener: `index.tsx` is the gate that routes on auth
     * state, but it already redirected us here and unmounted, so the listener
     * firing does not bring it back.
     *
     * It replaces to the **gate**, not to the inbox. A brand-new account is
     * signed in for the first time at exactly this moment, and going straight
     * to the tabs would step over the needs-onboarding check — which is to say
     * the one user the flow exists for would be the one user who never sees it.
     */
    function onSignedIn() {
        router.replace('/');
    }

    async function run(action: () => Promise<void>) {
        setBusy(true);
        setError(null);
        if (callbackError) router.setParams({ error: undefined });
        try {
            await action();
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Sign-in failed');
        } finally {
            setBusy(false);
        }
    }

    const signInAs = (target: string, profile?: Omit<LastAccount, 'handle'>) =>
        run(async () => {
            const result = await signInWithAtproto(target, profile);
            // A cancelled browser session is an ordinary outcome — the user
            // backed out. Say nothing and leave them on the form.
            if (result.status === 'signed-in') onSignedIn();
        });

    const onBlueskySignIn = () => {
        // A typed handle that exactly matches a suggestion keeps its avatar.
        const typed = handle.trim().replace(/^@/, '').toLowerCase();
        const match = suggestions.find((s) => s.handle.toLowerCase() === typed);
        return signInAs(handle, match ? { displayName: match.displayName, avatar: match.avatar } : undefined);
    };

    // Picking a suggestion signs in straight away, as on apps/web.
    const onPickSuggestion = (suggestion: HandleSuggestion) => {
        setSearching(false);
        setHandle(suggestion.handle);
        void signInAs(suggestion.handle, {
            displayName: suggestion.displayName,
            avatar: suggestion.avatar,
        });
    };

    const onPickLastAccount = (account: LastAccount) => {
        setSearching(false);
        setHandle(account.handle);
        void signInAs(account.handle, { displayName: account.displayName, avatar: account.avatar });
    };

    const onDevLogin = () =>
        run(async () => {
            await devLogin();
            onSignedIn();
        });

    const inputClassName = 'rounded-xl border border-border p-4 text-lg text-foreground';

    return (
        <View className="flex-1 justify-center gap-4 bg-background p-6">
            <Text className="text-3xl font-bold text-foreground">Vox Pop</Text>
            <Text className="text-base text-muted-foreground">Sign in with your Bluesky handle</Text>

            <TextInput
                className={inputClassName}
                value={handle}
                onChangeText={(text) => {
                    setSearching(true);
                    setHandle(text);
                }}
                placeholder="you.bsky.social"
                placeholderTextColor={colors.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                textContentType="username"
                autoFocus
            />

            {suggestions.length > 0 ? (
                <View className="overflow-hidden rounded-xl border border-border" testID="handle-suggestions">
                    {suggestions.map((s) => (
                        <AccountRow
                            key={s.did}
                            account={s}
                            disabled={busy}
                            onPress={() => onPickSuggestion(s)}
                            testID={`handle-suggestion-${s.handle}`}
                        />
                    ))}
                </View>
            ) : lastAccount && handle.trim().length === 0 ? (
                <View className="overflow-hidden rounded-xl border border-border">
                    <AccountRow
                        account={lastAccount}
                        disabled={busy}
                        onPress={() => onPickLastAccount(lastAccount)}
                        testID="last-account-row"
                    />
                </View>
            ) : null}

            {displayedError ? <Text className="text-sm text-destructive">{displayedError}</Text> : null}

            <Pressable
                accessibilityRole="button"
                className="items-center rounded-xl bg-primary p-4 disabled:opacity-60"
                disabled={busy || handle.trim().length === 0}
                onPress={onBlueskySignIn}
                testID="bluesky-login-button"
            >
                {busy ? (
                    <ActivityIndicator color={colors.primaryForeground} />
                ) : (
                    <Text className="text-lg font-semibold text-primary-foreground">
                        Continue with Bluesky
                    </Text>
                )}
            </Pressable>

            <Text className="text-center text-xs text-muted-foreground">
                Opens Bluesky to authorize. You&apos;ll add a phone number later so calls can reach
                you.
            </Text>

            {/*
              * Dev-only. `__DEV__` is a Metro build-time constant, so this whole
              * branch — and the transitive `devLogin` import — is eliminated from
              * a production bundle.
              *
              * The phone-OTP disclosure that used to live here is gone.
              * Adding a number is a Settings action now
              * (`LinkPhoneCard`), not an alternative way to sign in.
              */}
            {__DEV__ && DEV_LOGIN_CONFIGURED ? (
                <View className="mt-2 gap-3">
                    <Separator />
                    <Button
                        variant="outline"
                        onPress={onDevLogin}
                        disabled={busy}
                        testID="dev-login-button"
                    >
                        Dev login (devtester)
                    </Button>
                    <Text className="text-center text-xs text-muted-foreground">
                        Signs in as the seeded dev user against the local emulator.
                    </Text>
                </View>
            ) : null}
        </View>
    );
}
