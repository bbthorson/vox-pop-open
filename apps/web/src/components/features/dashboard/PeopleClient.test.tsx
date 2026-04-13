import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { PeopleClient } from './PeopleClient';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Mock ThreePaneLayout
vi.mock('@/components/layout/ThreePaneLayout', () => ({
    ThreePaneLayout: ({ leftPane, middlePane, rightPane }: { leftPane: React.ReactNode; middlePane: React.ReactNode; rightPane: React.ReactNode }) => (
        <div data-testid="mock-three-pane">
            <div data-testid="left-slot">{leftPane}</div>
            <div data-testid="middle-slot">{middlePane}</div>
            <div data-testid="right-slot">{rightPane}</div>
        </div>
    )
}));

function Wrapper({ children }: { children: React.ReactNode }) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return (
        <QueryClientProvider client={queryClient}>
            {children}
        </QueryClientProvider>
    );
}

describe('PeopleClient', () => {
    const mockProps = {
        enrichedRepliers: [],
    };

    it('renders empty states correctly', () => {
        render(<PeopleClient {...mockProps} />, { wrapper: Wrapper });
        expect(screen.getByText(/Your audience lives here/i)).toBeDefined();
        // Middle and right panels are dynamically loaded — they show loading skeletons
        // in the test environment, so we check the layout rendered
        expect(screen.getByTestId('mock-three-pane')).toBeDefined();
    });
});
