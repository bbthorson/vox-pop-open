import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, useEffect, useRef } from 'react';
import { telephonyClient } from '../lib/telephony-client';

interface ForwardingConfig {
    phoneNumber: string;
    lineType: string | null;
    carrier: string | null;
    tier: 'free' | 'paid';
    voxpopNumber: string;
    verificationStatus: 'pending' | 'verifying' | 'verified' | 'failed';
    verificationAttempts: number;
    failureReason: string | null;
    enabled: boolean;
}

interface ForwardingInstructions {
    carrier: { id: string; name: string } | null;
    steps: string[];
    isKnownCarrier: boolean;
}

interface SetupResponse {
    config: ForwardingConfig;
    instructions: ForwardingInstructions;
}

interface PhoneLookupResult {
    lineType: string | null;
    carrier: string | null;
}

const QUERY_KEY = ['call-forwarding'];
const POLL_INTERVAL = 3000;
const POLL_TIMEOUT = 60000;

/**
 * React Query hook for call forwarding CRUD + verification polling.
 */
export function useCallForwarding() {
    const queryClient = useQueryClient();
    const [isPolling, setIsPolling] = useState(false);
    const pollStartRef = useRef<number>(0);

    // Main config query — polls during verification
    const configQuery = useQuery({
        queryKey: QUERY_KEY,
        queryFn: async () => {
            const res = await telephonyClient.get<{ data: ForwardingConfig }>('/users/me/call-forwarding');
            return res.data;
        },
        retry: false,
        refetchInterval: isPolling ? POLL_INTERVAL : false,
    });

    // Stop polling on verification result or timeout
    useEffect(() => {
        if (!isPolling) return;
        const config = configQuery.data;
        if (config?.verificationStatus === 'verified' || config?.verificationStatus === 'failed') {
            setIsPolling(false);
        }
        if (Date.now() - pollStartRef.current > POLL_TIMEOUT) {
            setIsPolling(false);
        }
    }, [isPolling, configQuery.data]);

    // Phone lookup
    const lookupMutation = useMutation({
        mutationFn: async (phone: string) => {
            const res = await telephonyClient.get<{ data: PhoneLookupResult }>(
                `/users/me/phone-lookup?phone=${encodeURIComponent(phone)}`,
            );
            return res.data;
        },
    });

    // Setup forwarding
    const setupMutation = useMutation({
        mutationFn: async (params: { phoneNumber: string; tier: 'free' | 'paid' }) => {
            const res = await telephonyClient.post<{ data: SetupResponse }>('/users/me/call-forwarding', params);
            return res.data;
        },
        onSuccess: (data) => {
            queryClient.setQueryData(QUERY_KEY, data.config);
        },
    });

    // Remove forwarding
    const removeMutation = useMutation({
        mutationFn: async () => {
            await telephonyClient.delete('/users/me/call-forwarding');
        },
        onSuccess: () => {
            queryClient.setQueryData(QUERY_KEY, null);
            queryClient.invalidateQueries({ queryKey: QUERY_KEY });
        },
    });

    // Start verification
    const verifyMutation = useMutation({
        mutationFn: async () => {
            await telephonyClient.post('/users/me/call-forwarding/verify');
        },
        onSuccess: () => {
            pollStartRef.current = Date.now();
            setIsPolling(true);
            queryClient.invalidateQueries({ queryKey: QUERY_KEY });
        },
    });

    return {
        config: configQuery.data ?? null,
        configLoading: configQuery.isLoading,
        configError: configQuery.error,
        isPolling,

        lookup: lookupMutation.mutateAsync,
        lookupData: lookupMutation.data ?? null,
        lookupLoading: lookupMutation.isPending,

        setup: setupMutation.mutateAsync,
        setupLoading: setupMutation.isPending,
        setupError: setupMutation.error,
        instructions: setupMutation.data?.instructions ?? null,

        remove: removeMutation.mutateAsync,
        removeLoading: removeMutation.isPending,

        verify: verifyMutation.mutateAsync,
        verifyLoading: verifyMutation.isPending,
    };
}
