'use client';

import React, { createContext, useContext, useState, useCallback, useMemo, useRef } from 'react';
import type { RecaptchaVerifier } from '@/lib/firebase/client';

interface AuthGateState {
    /** Whether the auth gate is currently showing */
    isActive: boolean;
    /** Callbacks set by ReplyDot / EditorialPublicPrompt, consumed by AuthGateSheet */
    handlers: {
        onAuthenticated: () => void;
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
    /** Called to show the auth gate. */
    requestAuth: (onAuthenticated: () => void, onCancel: () => void) => void;
    /** Called when auth completes or is cancelled. */
    dismissAuth: () => void;
    /** Current bottom dot action (set by AuthGate, read by AuthGateSheet) */
    bottomDotAction: BottomDotAction | null;
    /** Called by AuthGate to update what the bottom dot does. */
    setBottomDotAction: (action: BottomDotAction | null) => void;
    /** Shared reCAPTCHA verifier — initialized eagerly by EditorialPublicPrompt, consumed by AuthGate. */
    recaptchaRef: React.MutableRefObject<RecaptchaVerifier | null>;
    /** Whether the reCAPTCHA verifier is ready. */
    recaptchaReady: boolean;
    /** Mark reCAPTCHA as ready (called after initialization). */
    setRecaptchaReady: (ready: boolean) => void;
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
 * embed-redirect redesign — pending uploads + top-frame nav replaced it.)
 */
export function TwoDotsAuthProvider({ children }: { children: React.ReactNode }) {
    const [authGate, setAuthGate] = useState<AuthGateState>({
        isActive: false,
        handlers: null,
    });
    const [bottomDotAction, setBottomDotAction] = useState<BottomDotAction | null>(null);
    const recaptchaRef = useRef<RecaptchaVerifier | null>(null);
    const [recaptchaReady, setRecaptchaReady] = useState(false);
    const [mergeState, setMergeState] = useState<MergeState | null>(null);

    const resetMerge = useCallback(() => {
        setMergeState(null);
    }, []);

    const requestAuth = useCallback((onAuthenticated: () => void, onCancel: () => void) => {
        setAuthGate({
            isActive: true,
            handlers: { onAuthenticated, onCancel },
        });
    }, []);

    const dismissAuth = useCallback(() => {
        setAuthGate({ isActive: false, handlers: null });
        setBottomDotAction(null);
    }, []);

    const value = useMemo(() => ({
        authGate,
        requestAuth,
        dismissAuth,
        bottomDotAction,
        setBottomDotAction,
        recaptchaRef,
        recaptchaReady,
        setRecaptchaReady,
        mergeState,
        setMergeState,
        resetMerge,
    }), [authGate, requestAuth, dismissAuth, bottomDotAction, recaptchaReady, mergeState, resetMerge]);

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
