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

    it('moves focus to next sibling row on ArrowDown', () => {
        render(
            <div>
                <DashboardListRow title="Row 1" onSelect={() => {}} testId="row-1" />
                <DashboardListRow title="Row 2" onSelect={() => {}} testId="row-2" />
                <DashboardListRow title="Row 3" onSelect={() => {}} testId="row-3" />
            </div>,
        );
        const row1 = screen.getByTestId('row-1');
        const row2 = screen.getByTestId('row-2');
        row1.focus();
        fireEvent.keyDown(row1, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(row2);
    });

    it('moves focus to previous sibling row on ArrowUp', () => {
        render(
            <div>
                <DashboardListRow title="Row 1" onSelect={() => {}} testId="row-1" />
                <DashboardListRow title="Row 2" onSelect={() => {}} testId="row-2" />
            </div>,
        );
        const row1 = screen.getByTestId('row-1');
        const row2 = screen.getByTestId('row-2');
        row2.focus();
        fireEvent.keyDown(row2, { key: 'ArrowUp' });
        expect(document.activeElement).toBe(row1);
    });

    it('arrow nav walks up past wrapper divs to find the list container', () => {
        // Reproduces the ReplyListItem shape: each row is wrapped in an
        // animation `<div>`, so the immediate parent has only one row child.
        // The arrow-nav logic must walk up to find the actual list container.
        render(
            <div>
                <div><DashboardListRow title="Wrapped 1" onSelect={() => {}} testId="w1" /></div>
                <div><DashboardListRow title="Wrapped 2" onSelect={() => {}} testId="w2" /></div>
                <div><DashboardListRow title="Wrapped 3" onSelect={() => {}} testId="w3" /></div>
            </div>,
        );
        const w1 = screen.getByTestId('w1');
        const w2 = screen.getByTestId('w2');
        w1.focus();
        fireEvent.keyDown(w1, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(w2);
    });

    it('arrow keys do not crash at list boundaries', () => {
        render(
            <div>
                <DashboardListRow title="Only row" onSelect={() => {}} testId="only" />
            </div>,
        );
        const row = screen.getByTestId('only');
        row.focus();
        // Should not throw or move focus when there's no sibling
        expect(() => {
            fireEvent.keyDown(row, { key: 'ArrowDown' });
            fireEvent.keyDown(row, { key: 'ArrowUp' });
        }).not.toThrow();
        expect(document.activeElement).toBe(row);
    });
});
