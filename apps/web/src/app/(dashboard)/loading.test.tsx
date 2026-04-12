import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import Loading from './loading';
import React from 'react';

// Mock ThreePaneLayout to verify panes are rendered
vi.mock('@/components/layout/ThreePaneLayout', () => ({
    ThreePaneLayout: ({ leftPane, middlePane, rightPane }: { leftPane: React.ReactNode; middlePane: React.ReactNode; rightPane: React.ReactNode }) => (
        <div data-testid="mock-three-pane">
            <div data-testid="left-slot">{leftPane}</div>
            <div data-testid="middle-slot">{middlePane}</div>
            <div data-testid="right-slot">{rightPane}</div>
        </div>
    )
}));

describe('Dashboard Loading', () => {
    it('renders three skeleton panes', () => {
        render(<Loading />);
        expect(screen.getByTestId('mock-three-pane')).toBeDefined();
        expect(screen.getByTestId('left-slot')).toBeDefined();
        expect(screen.getByTestId('middle-slot')).toBeDefined();
        expect(screen.getByTestId('right-slot')).toBeDefined();
    });
});
