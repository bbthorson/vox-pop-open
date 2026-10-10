import type { NumberKind } from '@vox-pop/shared/types/records';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { applyExtensionChange } from '@vox-pop/shared/types/voicemail';
import { useAuth } from '@/auth/AuthContext';
import { queryKeys } from '@/lib/query-keys';
import * as forwarding from '@/services/call-forwarding';
import {
    VERIFICATION_POLL_MS,
    forwardingStepFor,
    type ForwardingConfig,
    type ForwardingInstructions,
} from '@/services/call-forwarding-wire';
import * as voicemail from '@/services/voicemail';
import type { VoicemailRouting } from '@/services/voicemail';

/**
 * Call-routing hooks — the data layer behind `/settings/calls`.
 *
 * Covers both halves of the screen: the voicemail binding (BFF) and the
 * forwarding config (apps/telephony). They are separate services and separate
 * queries; the screen is what makes them one subject.
 */

/**
 * The viewer's forwarding config. `null` means "not set up", not "failed".
 *
 * `poll: false` suppresses the verification poll below — the screen passes it
 * once it has declared a timeout, since the config will stay on `verifying`
 * indefinitely and there is nothing left to wait for.
 */
export function useForwardingConfig({ poll = true }: { poll?: boolean } = {}) {
    // Same auth gate as the other feeds: a cold start would otherwise fire
    // before the session store restores the user and spend a 401.
    const { user } = useAuth();

    return useQuery<ForwardingConfig | null>({
        queryKey: queryKeys.callRouting.forwarding(),
        queryFn: () => forwarding.fetchForwardingConfig(),
        enabled: user != null,
        /**
         * Poll only while a verification call is in flight.
         *
         * The result of that call arrives at telephony's SIP webhook, never at
         * this client, so polling is the only way the screen learns the answer.
         * Expressing it as `refetchInterval` — rather than web's `setInterval`
         * inside an effect — means React Query owns the timer's lifetime, so it
         * stops on unmount, on backgrounding, and the moment the status moves
         * off `verifying`, with no cleanup to get wrong.
         */
        refetchInterval: (query) =>
            poll && forwardingStepFor(query.state.data ?? null) === 'verifying'
                ? VERIFICATION_POLL_MS
                : false,
    });
}

/**
 * Shared success handling: every forwarding mutation changes the config the
 * query above is reading, so each one invalidates it rather than patching the
 * cache. The server's copy is authoritative — it carries verification state
 * this client cannot compute.
 */
function useForwardingMutation<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: fn,
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.callRouting.all });
        },
    });
}

/** Look a number up before setup — carrier + line type, no writes. */
export function usePhoneLookup() {
    // Deliberately NOT a `useForwardingMutation`: a lookup writes nothing, so
    // invalidating the config afterwards would be a pointless refetch.
    return useMutation({ mutationFn: (e164: string) => forwarding.lookupPhone(e164) });
}

/**
 * The carrier dial codes for the current config.
 *
 * Derived server-side from the stored carrier + number
 * (`GET /users/me/call-forwarding/instructions`), so they survive a reload —
 * the setup response is no longer the only copy that ever exists.
 *
 * Gated on `enabled` because the route 404s without a config, and asking for
 * instructions before there is anything to instruct is a wasted request.
 */
export function useForwardingInstructions({ enabled }: { enabled: boolean }) {
    const { user } = useAuth();

    return useQuery<ForwardingInstructions | null>({
        queryKey: queryKeys.callRouting.instructions(),
        queryFn: () => forwarding.fetchForwardingInstructions(),
        enabled: user != null && enabled,
        // Static per config: the carrier table is a constant and the config's
        // carrier only changes by tearing the whole thing down (which
        // invalidates this key anyway).
        staleTime: Infinity,
    });
}

/**
 * Create the config and get the carrier-specific steps back.
 *
 * The steps are written straight into the instructions cache rather than left
 * to be refetched: the POST already returned exactly what
 * `GET /instructions` would re-derive, so refetching would spend a request to
 * learn something already in hand.
 */
export function useSetupForwarding() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ e164, numberKind }: { e164: string; numberKind: NumberKind }) =>
            forwarding.setupForwarding(e164, numberKind),
        onSuccess: (result) => {
            queryClient.setQueryData(queryKeys.callRouting.instructions(), result.instructions);
            // Scoped to the config, so the seed above isn't immediately
            // invalidated by a broader sweep.
            void queryClient.invalidateQueries({ queryKey: queryKeys.callRouting.forwarding() });
        },
    });
}

/**
 * Place the verification call. The verdict arrives via the poll above.
 *
 * `<void, void>` is explicit because a zero-argument `mutationFn` otherwise
 * infers its variables as `unknown`, and React Query then insists on an
 * argument at every call site.
 */
export function useStartVerification() {
    return useForwardingMutation<void, void>(() => forwarding.startVerification());
}

/** Tear the config down (and release a dedicated number, if any). */
export function useRemoveForwarding() {
    return useForwardingMutation<void, void>(() => forwarding.removeForwarding());
}

/**
 * The voicemail binding.
 *
 * Failure is not surfaced as an error state by the screen — a missing routing
 * read means "we can't confirm a pinned default", and the newest-prompt
 * fallback it then describes is what the telephony service does anyway.
 */
export function useVoicemailRouting() {
    const { user } = useAuth();

    return useQuery<VoicemailRouting>({
        queryKey: queryKeys.callRouting.voicemail(),
        queryFn: () => voicemail.fetchVoicemailRouting(),
        enabled: user != null,
    });
}

/**
 * Pin the prompt that greets callers — `null` follows the newest live prompt.
 *
 * The response is written straight into the routing cache rather than
 * invalidated: the PUT echoes the new `defaultPromptId`, so a refetch would
 * spend a request to learn what is already in hand, and the readout above it
 * would flicker through a loading state on every change. `extensions` is
 * carried over from the previous value — this route does not touch it, and
 * dropping it would leave the cache asserting an empty extension map.
 *
 * Nothing is written optimistically. A rejected pin (403 on someone else's
 * prompt) would otherwise show the wrong greeting until the error landed, and
 * this is one tap on a screen whose entire job is reporting the truth.
 */
export function useSetDefaultVoicemailPrompt() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: (promptId: string | null) => voicemail.setDefaultVoicemailPrompt(promptId),
        onSuccess: (defaultPromptId) => {
            queryClient.setQueryData<VoicemailRouting>(
                queryKeys.callRouting.voicemail(),
                (previous) => ({ extensions: previous?.extensions ?? {}, defaultPromptId }),
            );
        },
    });
}

/**
 * Give a prompt a keypad code, or clear it.
 *
 * The cached map is rebuilt with `applyExtensionChange` — the shared mirror of
 * the server's transaction — rather than merged. A merge would leave the
 * prompt's OLD code in the local map after a reassignment, so the editor would
 * show one prompt answering to two extensions until the next cold read.
 */
export function useSetPromptExtension() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ promptId, extension }: { promptId: string; extension: string | null }) =>
            voicemail.setPromptExtension(promptId, extension),
        onSuccess: (result) => {
            queryClient.setQueryData<VoicemailRouting>(
                queryKeys.callRouting.voicemail(),
                (previous) => ({
                    defaultPromptId: previous?.defaultPromptId ?? null,
                    extensions: applyExtensionChange(
                        previous?.extensions ?? {},
                        result.promptId,
                        result.extension,
                    ),
                }),
            );
        },
    });
}
