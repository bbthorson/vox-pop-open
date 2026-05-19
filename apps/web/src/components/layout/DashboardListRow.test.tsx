import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { DashboardListRow } from './DashboardListRow';

describe('DashboardListRow', () => {
    it('renders title, meta, and slot content', () => {
        render(
            <DashboardListRow
                title="Row title"
                metaLine="Secondary line"
                leftSlot={<span data-testid="left">L</span>}
                rightSlot={<span data-testid="right">R</span>}
            />,
        );
        expect(screen.getByText('Row title')).toBeDefined();
        expect(screen.getByText('Secondary line')).toBeDefined();
        expect(screen.getByTestId('left')).toBeDefined();
        expect(screen.getByTestId('right')).toBeDefined();
    });

    it('applies the primary left-rail border when selected', () => {
        const { container } = render(
            <DashboardListRow isSelected onSelect={() => {}} title="Selected row" />,
        );
        const row = container.firstChild as HTMLElement;
        expect(row.className).toContain('border-l-primary');
        expect(row.className).toContain('bg-accent');
    });

    it('applies subtle emphasis (opacity-60) when emphasis="subtle"', () => {
        const { container } = render(
            <DashboardListRow emphasis="subtle" title="Dim row" />,
        );
        const row = container.firstChild as HTMLElement;
        expect(row.className).toContain('opacity-60');
    });

    it('applies muted background when emphasis="unread"', () => {
        const { container } = render(
            <DashboardListRow emphasis="unread" title="Unread row" />,
        );
        const row = container.firstChild as HTMLElement;
        expect(row.className).toContain('bg-muted/50');
    });

    it('selection wins over unread emphasis (accent bg, not muted)', () => {
        const { container } = render(
            <DashboardListRow
                emphasis="unread"
                isSelected
                onSelect={() => {}}
                title="Selected unread row"
            />,
        );
        const row = container.firstChild as HTMLElement;
        expect(row.className).toContain('bg-accent');
        expect(row.className).not.toContain('bg-muted/50');
    });

    it('fires onSelect when the row is clicked', () => {
        const onSelect = vi.fn();
        render(<DashboardListRow onSelect={onSelect} title="Clickable" testId="row" />);
        const row = screen.getByTestId('row');
        fireEvent.click(row);
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it('fires onSelect on Enter and Space keypress', () => {
        const onSelect = vi.fn();
        render(<DashboardListRow onSelect={onSelect} title="Keyboard" testId="row" />);
        const row = screen.getByTestId('row');
        fireEvent.keyDown(row, { key: 'Enter' });
        fireEvent.keyDown(row, { key: ' ' });
        expect(onSelect).toHaveBeenCalledTimes(2);
    });

    it('does not set role="button" when onSelect is omitted', () => {
        render(<DashboardListRow title="Read-only" testId="row" />);
        const row = screen.getByTestId('row');
        expect(row.getAttribute('role')).toBeNull();
    });
});
