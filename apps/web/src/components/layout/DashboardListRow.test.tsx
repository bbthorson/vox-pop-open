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
        // A *tint*, never the raw token. Filling the row with `--accent` (the
        // brand golden orange) drops `text-muted-foreground` metadata to
        // 2.16:1. `toContain('bg-accent')` would match the tint too, so assert
        // the exact class and explicitly reject the full-opacity fill.
        expect(row.className).toContain('bg-accent/15');
        expect(row.className.split(/\s+/)).not.toContain('bg-accent');
    });

    it('never fills a row with the raw accent token, selected or hovered', () => {
        const { container } = render(
            <DashboardListRow isSelected onSelect={() => {}} title="Row" />,
        );
        const classes = (container.firstChild as HTMLElement).className.split(/\s+/);
        // Guards the D7 regression from either direction: an un-tinted
        // selection fill, or a hover stronger than the selection it sits under.
        expect(classes).not.toContain('bg-accent');
        expect(classes).not.toContain('hover:bg-accent/50');
    });

    it('hovers lighter than it selects, so hover never outweighs selection', () => {
        const { container } = render(
            <DashboardListRow onSelect={() => {}} title="Hoverable row" />,
        );
        const row = container.firstChild as HTMLElement;
        expect(row.className).toContain('hover:bg-accent/10');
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
        expect(row.className).toContain('bg-accent/15');
        expect(row.className).not.toContain('bg-muted/50');
    });

    it('fires onSelect when the row is clicked', () => {
        const onSelect = vi.fn();
        render(<DashboardListRow onSelect={onSelect} title="Clickable" testId="row" />);
        const row = screen.getByTestId('row');
        fireEvent.click(row);
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it('fires onSelect when the native row trigger button is activated', () => {
        const onSelect = vi.fn();
        render(<DashboardListRow onSelect={onSelect} title="Keyboard" testId="row" />);
        const trigger = screen.getByRole('button', { name: 'Keyboard' });
        fireEvent.click(trigger);
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it('keeps slot buttons as siblings rather than nested inside the row trigger (W-H1)', () => {
        const onSelect = vi.fn();
        render(
            <DashboardListRow
                onSelect={onSelect}
                title="Row"
                rightSlot={<button type="button">Share</button>}
            />,
        );
        const rowTrigger = screen.getByRole('button', { name: 'Row' });
        const share = screen.getByRole('button', { name: 'Share' });

        // Neither button contains the other — no nested interactive controls.
        expect(rowTrigger.contains(share)).toBe(false);
        expect(share.contains(rowTrigger)).toBe(false);

        fireEvent.click(share);
        expect(onSelect).not.toHaveBeenCalled();
    });

    it('does not render a trigger button when onSelect is omitted', () => {
        render(<DashboardListRow title="Read-only" testId="row" />);
        const row = screen.getByTestId('row');
        expect(row.getAttribute('role')).toBeNull();
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('moves focus to next sibling row on ArrowDown', () => {
        render(
            <div>
                <DashboardListRow title="Row 1" onSelect={() => {}} testId="row-1" />
                <DashboardListRow title="Row 2" onSelect={() => {}} testId="row-2" />
                <DashboardListRow title="Row 3" onSelect={() => {}} testId="row-3" />
            </div>,
        );
        const row1 = screen.getByRole('button', { name: 'Row 1' });
        const row2 = screen.getByRole('button', { name: 'Row 2' });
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
        const row1 = screen.getByRole('button', { name: 'Row 1' });
        const row2 = screen.getByRole('button', { name: 'Row 2' });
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
        const w1 = screen.getByRole('button', { name: 'Wrapped 1' });
        const w2 = screen.getByRole('button', { name: 'Wrapped 2' });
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
        const row = screen.getByRole('button', { name: 'Only row' });
        row.focus();
        // Should not throw or move focus when there's no sibling
        expect(() => {
            fireEvent.keyDown(row, { key: 'ArrowDown' });
            fireEvent.keyDown(row, { key: 'ArrowUp' });
        }).not.toThrow();
        expect(document.activeElement).toBe(row);
    });
});

describe('DashboardListRow selection semantics (C10)', () => {
    // July audit C10, itself June's D9: selection was conveyed by the left rail
    // and the accent tint only, so a screen-reader user could not tell which
    // row the detail pane was showing.
    it('marks the selected row trigger with aria-current', () => {
        render(<DashboardListRow isSelected onSelect={() => {}} title="Selected row" />);
        const trigger = screen.getByRole('button', { name: 'Selected row' });
        expect(trigger.getAttribute('aria-current')).toBe('true');
    });

    // `aria-current` and not `aria-pressed` precisely so unselected rows stay
    // silent — asserting the absence is what keeps a future change from
    // "fixing" this back into a list where every row announces a state.
    it('leaves unselected rows with no aria-current', () => {
        render(<DashboardListRow isSelected={false} onSelect={() => {}} title="Row" />);
        const trigger = screen.getByRole('button', { name: 'Row' });
        expect(trigger.hasAttribute('aria-current')).toBe(false);
        expect(trigger.hasAttribute('aria-pressed')).toBe(false);
    });

    // A row with no `onSelect` is not interactive at all — it renders no button
    // trigger, so claiming currency would be a lie about a non-widget.
    it('does not mark a non-interactive row, even when isSelected is passed', () => {
        const { container } = render(<DashboardListRow isSelected title="Static row" />);
        const row = container.firstChild as HTMLElement;
        expect(row.hasAttribute('role')).toBe(false);
        expect(row.hasAttribute('aria-current')).toBe(false);
        expect(screen.queryByRole('button')).toBeNull();
    });
});
