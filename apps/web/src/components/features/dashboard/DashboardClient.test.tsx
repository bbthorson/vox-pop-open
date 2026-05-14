import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Mock server-only and Firebase before importing anything else
vi.mock('server-only', () => ({}));
vi.mock('@/lib/firebase/admin', () => ({
    getAdminDb: vi.fn(),
    getAdminAuth: vi.fn(),
}));
vi.mock('@/lib/firebase/client', () => ({
    app: {},
    auth: { onAuthStateChanged: vi.fn(() => () => {}) },
    db: {},
    storage: {},
    functions: {},
    messaging: undefined,
    analytics: undefined,
    onIdTokenChanged: vi.fn(() => () => {}),
    httpsCallable: vi.fn(),
    doc: vi.fn(),
    updateDoc: vi.fn(),
    arrayUnion: vi.fn(),
    getDoc: vi.fn(),
    setDoc: vi.fn(),
    RecaptchaVerifier: vi.fn(),
    linkWithCredential: vi.fn(),
    PhoneAuthProvider: vi.fn(),
    signInWithCustomToken: vi.fn(),
    sendSignInLinkToEmail: vi.fn(),
    isSignInWithEmailLink: vi.fn(),
    signInWithEmailLink: vi.fn(),
}));

import { DashboardClient } from './DashboardClient';
import React from 'react';

// Mock ThreePaneLayout to verify props
vi.mock('@/components/layout/ThreePaneLayout', () => ({
    ThreePaneLayout: ({ leftPane, middlePane, rightPane }: { leftPane: React.ReactNode; middlePane: React.ReactNode; rightPane: React.ReactNode }) => (
        <div data-testid="mock-three-pane">
            <div data-testid="left-slot">{leftPane}</div>
            <div data-testid="middle-slot">{middlePane}</div>
            <div data-testid="right-slot">{rightPane}</div>
        </div>
    )
}));

// Mock router
vi.mock('next/navigation', () => ({
    useRouter: () => ({ push: vi.fn() })
}));

// Mock useAuth — DashboardClient + the dashboard hooks consume authenticatedApi.
// Resolve get() to an empty PromptPage so the real useInfiniteQuery in
// useDashboardData (the test uses a real QueryClient, not a mocked one) can
// call getNextPageParam without crashing on undefined.
vi.mock('@/components/auth/FirebaseAuthProvider', () => ({
    useAuth: () => ({
        authenticatedApi: {
            get: vi.fn().mockResolvedValue({ data: [], nextCursor: null, replies: [] }),
            post: vi.fn().mockResolvedValue({}),
            patch: vi.fn().mockResolvedValue({}),
            delete: vi.fn().mockResolvedValue({}),
        },
    }),
}));

describe('DashboardClient', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const mockProps = {
        leftPane: <div data-testid="mock-left">Left</div>,
        prompt: null,
        replies: []
    };

    it('renders the three pane structure', () => {
        render(<QueryClientProvider client={queryClient}><DashboardClient {...mockProps} /></QueryClientProvider>);
        expect(screen.getByTestId('mock-three-pane')).toBeDefined();
        expect(screen.getByTestId('mock-left')).toBeDefined();
    });

    it('renders empty state in middle pane when no prompt is selected', () => {
        render(<QueryClientProvider client={queryClient}><DashboardClient {...mockProps} /></QueryClientProvider>);
        expect(screen.getByText(/Select a Prompt/i)).toBeDefined();
    });
});
