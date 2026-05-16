import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import Loading from './loading';
import React from 'react';

vi.mock('@/components/layout/WorkspaceLayout', () => ({
    WorkspaceLayout: ({ listPane, detailPane }: { listPane: React.ReactNode; detailPane: React.ReactNode }) => (
        <div data-testid="mock-two-pane">
            <div data-testid="list-slot">{listPane}</div>
            <div data-testid="detail-slot">{detailPane}</div>
        </div>
    )
}));

describe('Dashboard Loading', () => {
    it('renders the 2-pane skeleton shell', () => {
        render(<Loading />);
        expect(screen.getByTestId('mock-two-pane')).toBeDefined();
        expect(screen.getByTestId('list-slot')).toBeDefined();
        expect(screen.getByTestId('detail-slot')).toBeDefined();
    });
});
