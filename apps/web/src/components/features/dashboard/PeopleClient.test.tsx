import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { PeopleClient } from './PeopleClient';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/components/layout/WorkspaceLayout', () => ({
    WorkspaceLayout: ({ listPane, detailPane }: { listPane: React.ReactNode; detailPane: React.ReactNode }) => (
        <div data-testid="mock-two-pane">
            <div data-testid="list-slot">{listPane}</div>
            <div data-testid="detail-slot">{detailPane}</div>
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

    it('renders the 2-pane shell with empty state copy in the list slot', () => {
        render(<PeopleClient {...mockProps} />, { wrapper: Wrapper });
        expect(screen.getByText(/Your audience lives here/i)).toBeDefined();
        // Detail pane is dynamically loaded; the layout shell renders synchronously.
        expect(screen.getByTestId('mock-two-pane')).toBeDefined();
    });
});
