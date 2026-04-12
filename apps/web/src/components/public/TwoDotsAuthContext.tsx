'use client';

import React, { createContext, useContext, useState, useCallback, useMemo, useRef } from 'react';
import type { RecaptchaVerifier } from '@/lib/firebase/client';

interface AuthGateState {
    /** Whether the auth gate is currently showing */
    isActive: boolean;
    /** Callbacks set by ReplyDot, consumed by TwoDotsLayout */
    handlers: {
        onAuthenticated: (token?: string) => void;
        onCancel: () => void;
    } | null;
}

/** Bottom dot action state — what the bottom dot should show/do in auth mode */
interface BottomDotAction {
    /** 'cancel' shows X, 'dial' shows Phone icon */
    mode: 'cancel' | 'dial';
    /** Trigger function for the current mode */
    onTrigger: () => void;
}

/** Merge animation state — dots come together after successful reply */
export interface MergeState {
    phase: 'merging' | 'merged';
    /** Whether the user authenticated during this session (show "Create profile" CTA) */
    isNewUser: boolean;
}

interface TwoDotsAuthContextValue {
    authGate: AuthGateState;
    /** Called by ReplyDot to show the auth gate. onAuthenticated receives the token when available (embed flow). */
    requestAuth: (onAuthenticated: (token?: string) => void, onCancel: () => void) => void;
    /** Called when auth completes or is cancelled */
    dismissAuth: () => void;
    /** Bearer token received from popup auth (embed flow) */
    bearerToken: string | null;
    /** Store a Bearer token from popup auth */
    setBearerToken: (token: string) => void;
    /** Current bottom dot action (set by AuthGate, read by TwoDotsLayout) */
    bottomDotAction: BottomDotAction | null;
    /** Called by AuthGate to update what the bottom dot does */
    setBottomDotAction: (action: BottomDotAction | null) => void;
    /** Shared reCAPTCHA verifier — initialized eagerly by TwoDotsLayout, consumed by AuthGate */
    recaptchaRef: React.MutableRefObject<RecaptchaVerifier | null>;
    /** Whether the reCAPTCHA verifier is ready */
    recaptchaReady: boolean;
    /** Mark reCAPTCHA as ready (called after initialization) */
    setRecaptchaReady: (ready: boolean) => void;
    /** Merge animation state — dots combine after successful reply */
    mergeState: MergeState | null;
    /** Trigger the dots-merge animation after successful submission */
    setMergeState: (state: MergeState | null) => void;
    /** Reset from merged state back to two-dot idle */
    resetMerge: () => void;
}

const TwoDotsAuthContext = createContext<TwoDotsAuthContextValue | null>(null);

/**
 * Provider that coordinates auth state between ReplyDot and TwoDotsLayout.
 *
 * ReplyDot calls `requestAuth()` when a user needs to authenticate.
 * TwoDotsLayout reads `authGate` to show/hide the AuthGate component
 * and adjust dot sizing.
 *
 * In embed mode, `bearerToken` holds the Firebase ID token received
 * from the popup auth window, used as Bearer auth for API calls.
 */
export function TwoDotsAuthProvider({ children }: { children: React.ReactNode }) {
    const [authGate, setAuthGate] = useState<AuthGateState>({
        isActive: false,
        handlers: null,
    });
    const [bearerToken, setBearerTokenState] = useState<string | null>(null);
    const [bottomDotAction, setBottomDotAction] = useState<BottomDotAction | null>(null);
    const recaptchaRef = useRef<RecaptchaVerifier | null>(null);
    const [recaptchaReady, setRecaptchaReady] = useState(false);
    const [mergeState, setMergeState] = useState<MergeState | null>(null);

    const resetMerge = useCallback(() => {
        setMergeState(null);
    }, []);

    const requestAuth = useCallback((onAuthenticated: (token?: string) => void, onCancel: () => void) => {
        setAuthGate({
            isActive: true,
            handlers: { onAuthenticated, onCancel },
        });
    }, []);

    const dismissAuth = useCallback(() => {
        setAuthGate({ isActive: false, handlers: null });
        setBottomDotAction(null);
    }, []);

    const setBearerToken = useCallback((token: string) => {
        setBearerTokenState(token);
    }, []);

    const value = useMemo(() => ({
        authGate,
        requestAuth,
        dismissAuth,
        bearerToken,
        setBearerToken,
        bottomDotAction,
        setBottomDotAction,
        recaptchaRef,
        recaptchaReady,
        setRecaptchaReady,
        mergeState,
        setMergeState,
        resetMerge,
    }), [authGate, requestAuth, dismissAuth, bearerToken, setBearerToken, bottomDotAction, recaptchaReady, mergeState, resetMerge]);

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
