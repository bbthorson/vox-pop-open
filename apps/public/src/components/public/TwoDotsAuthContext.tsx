'use client';

import React, { createContext, useContext, useState, useCallback, useMemo } from 'react';

interface AuthGateState {
    /** Whether the auth gate is currently showing */
    isActive: boolean;
    /** Callbacks set by ReplyDot / EditorialPublicPrompt, consumed by AuthGateSheet */
    handlers: {
        onAuthenticated: () => void;
        onCancel: () => void;
        /** The recording waiting on this auth, when there is one (see `requestAuth`). */
        audioBlob?: Blob;
    } | null;
}

/** Merge animation state — dots come together after successful reply */
interface MergeState {
    phase: 'merging' | 'merged';
    /** Whether the user authenticated during this session (show "Create profile" CTA) */
    isNewUser: boolean;
}

interface TwoDotsAuthContextValue {
    authGate: AuthGateState;
    /** Called to show the auth gate. */
    requestAuth: (
        onAuthenticated: () => void,
        onCancel: () => void,
        context?: { audioBlob?: Blob },
    ) => void;
    /** Called when auth completes or is cancelled. */
    dismissAuth: () => void;
    /** Merge animation state — dots combine after successful submission. */
    mergeState: MergeState | null;
    /** Trigger the dots-merge animation after successful submission. */
    setMergeState: (state: MergeState | null) => void;
    /** Reset from merged state back to two-dot idle. */
    resetMerge: () => void;
}

const TwoDotsAuthContext = createContext<TwoDotsAuthContextValue | null>(null);

/**
 * Provider that coordinates auth state across the editorial prompt page.
 *
 * `requestAuth()` is called by whoever needs to gate a reply submission
 * behind auth — today that's `ReplyDot` (on-site path) and
 * `EditorialPublicPrompt` (embed-redirect pending-handoff). `AuthGateSheet`
 * reads `authGate` to show/hide the bottom sheet.
 *
 * (Historical note: `bearerToken`/`setBearerToken` lived here to ferry
 * embed popup-auth tokens. The popup flow was removed in the
 * embed-redirect redesign — pending uploads + top-frame nav replaced it.
 * `bottomDotAction`/`setBottomDotAction` also lived here, for a bottom-dot
 * affordance that was never built: AuthGate wrote to it on every phase
 * change and nothing ever read it back.)
 */
export function TwoDotsAuthProvider({ children }: { children: React.ReactNode }) {
    const [authGate, setAuthGate] = useState<AuthGateState>({
        isActive: false,
        handlers: null,
    });
    const [mergeState, setMergeState] = useState<MergeState | null>(null);

    const resetMerge = useCallback(() => {
        setMergeState(null);
    }, []);

    const requestAuth = useCallback((
        onAuthenticated: () => void,
        onCancel: () => void,
        context?: { audioBlob?: Blob },
    ) => {
        setAuthGate({
            isActive: true,
            handlers: { onAuthenticated, onCancel, audioBlob: context?.audioBlob },
        });
    }, []);

    const dismissAuth = useCallback(() => {
        setAuthGate({ isActive: false, handlers: null });
    }, []);

    const value = useMemo(() => ({
        authGate,
        requestAuth,
        dismissAuth,
        mergeState,
        setMergeState,
        resetMerge,
    }), [authGate, requestAuth, dismissAuth, mergeState, resetMerge]);

    return (
        <TwoDotsAuthContext.Provider value={value}>
            {children}
        </TwoDotsAuthContext.Provider>
    );
}

export function useTwoDotsAuth(): TwoDotsAuthContextValue {
    const ctx = useContext(TwoDotsAuthContext);
    if (!ctx) {
        throw new Error('useTwoDotsAuth must be used within TwoDotsAuthProvider');
    }
    return ctx;
}
