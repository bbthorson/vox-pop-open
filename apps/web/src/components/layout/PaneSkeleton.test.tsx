import React from 'react';
import { render, within } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { ListPaneSkeleton, DetailPaneSkeleton } from './PaneSkeleton';
import { PanelHeader } from './PanelHeader';
import { DashboardListRow } from './DashboardListRow';

/**
 * July audit C1 and C11: the two hand-drawn dashboard skeletons had each
 * drifted from the panels they stood in for, so the list jumped on paint.
 *
 * These assert the *derivation* rather than the numbers. Pinning `h-12` here
 * would just move the copy — the point is that the skeleton's header IS
 * `PanelHeader`, so when that component's height changes the skeleton follows
 * and this test keeps passing. What is worth pinning is the phantom avatar,
 * which was invented by the skeletons and never existed in a row.
 */
describe('PaneSkeleton geometry (C1, C11)', () => {
    /** The header element as `PanelHeader` renders it, by its sticky bar classes. */
    function headerOf(container: HTMLElement) {
        return container.querySelector('.sticky');
    }

    it('draws its header with the real PanelHeader', () => {
        const { container } = render(<ListPaneSkeleton />);
        const real = render(<PanelHeader title="Inbox" />);

        const skeletonHeader = headerOf(container);
        const realHeader = headerOf(real.container);
        expect(skeletonHeader).not.toBeNull();
        expect(realHeader).not.toBeNull();

        // Same height, padding and border as the bar it replaces — derived,
        // because it is literally the same component.
        expect(skeletonHeader!.className).toBe(realHeader!.className);
    });

    it('gives the detail pane the same header treatment', () => {
        const { container } = render(<DetailPaneSkeleton />);
        expect(headerOf(container)).not.toBeNull();
    });

    // The regression that made the list jump *left*: both skeletons drew a
    // 36px circular avatar per row, but no list row in the app passes a
    // `leftSlot`, so the real rows have no such column.
    it('draws no avatar column, because no list row has one', () => {
        const { container } = render(<ListPaneSkeleton />);
        expect(container.querySelectorAll('.rounded-full').length).toBe(0);

        const row = render(
            <DashboardListRow title="Someone" metaLine="2 replies" onSelect={() => {}} />,
        );
        expect(row.container.querySelectorAll('.rounded-full').length).toBe(0);
    });

    it('renders a title when the route knows one, and a placeholder when it does not', () => {
        // Scoped with `within`: both renders mount into the same document, so
        // an unscoped query for "People" finds the titled pane either way.
        const titled = render(<ListPaneSkeleton title="People" />);
        expect(within(titled.container).getByText('People')).toBeDefined();

        const untitled = render(<ListPaneSkeleton />);
        expect(within(untitled.container).queryByText('People')).toBeNull();
    });

    // A skeleton is decoration; a screen reader should hear the panel that
    // replaces it, not a list of eight empty placeholders.
    it('hides its placeholder content from assistive tech', () => {
        const { container } = render(<ListPaneSkeleton />);
        expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull();
    });
});
