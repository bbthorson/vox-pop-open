import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import { ReplyListItemMenu } from './ReplyListItemMenu';

function renderMenu(
    opts: {
        isArchived?: boolean;
        isRead?: boolean;
        onStatusChange?: () => void;
        onMarkUnread?: () => void;
    } = {},
) {
    const onStatusChange = opts.onStatusChange ?? vi.fn();
    const onMarkUnread = opts.onMarkUnread ?? vi.fn();
    const utils = render(
        <ReplyListItemMenu
            isArchived={opts.isArchived ?? false}
            isRead={opts.isRead ?? false}
            onStatusChange={onStatusChange}
            onMarkUnread={onMarkUnread}
        />,
    );
    return { ...utils, onStatusChange, onMarkUnread };
}

const trigger = () => screen.getByRole('button', { name: 'Reply actions' });

describe('ReplyListItemMenu', () => {
    describe('touch visibility', () => {
        // The R5 regression: a flat `opacity-0 group-hover:opacity-100` left
        // Archive and Delete permanently invisible — but still hittable — on
        // any device without hover.
        it('is not unconditionally transparent', () => {
            renderMenu();
            const classes = trigger().className.split(/\s+/);
            expect(classes).toContain('opacity-100');
            expect(classes).not.toContain('opacity-0');
        });

        it('scopes hover-to-reveal to pointers that actually hover', () => {
            renderMenu();
            const cls = trigger().className;
            // Both halves must carry the media condition, or coarse-pointer
            // devices fall back to a hidden trigger again.
            expect(cls).toContain('[@media(hover:hover)]:opacity-0');
            expect(cls).toContain('[@media(hover:hover)]:group-hover:opacity-100');
        });

        it('stays visible while focused or while its menu is open', () => {
            renderMenu();
            const cls = trigger().className;
            expect(cls).toContain('focus-visible:opacity-100');
            expect(cls).toContain('data-[state=open]:opacity-100');
        });
    });

    describe('accessibility affordances Radix provides', () => {
        it('exposes menu semantics on the trigger', () => {
            renderMenu();
            expect(trigger()).toHaveAttribute('aria-haspopup', 'menu');
            expect(trigger()).toHaveAttribute('aria-expanded', 'false');
        });

        it('marks the trigger expanded once open', async () => {
            const user = userEvent.setup();
            renderMenu();
            // Hold the node: Radix's DropdownMenu is modal by default, so once
            // it opens everything outside the menu is `aria-hidden` and a
            // role-based query can no longer reach the trigger.
            const el = trigger();
            await user.click(el);
            await waitFor(() => expect(el).toHaveAttribute('aria-expanded', 'true'));
        });

        it('closes on Escape — the hand-rolled menu only closed on mousedown', async () => {
            const user = userEvent.setup();
            renderMenu();
            await user.click(trigger());
            await screen.findByRole('menuitem', { name: /Archive/ });

            await user.keyboard('{Escape}');

            await waitFor(() =>
                expect(screen.queryByRole('menuitem', { name: /Archive/ })).toBeNull(),
            );
        });

        it('renders its actions as menu items', async () => {
            const user = userEvent.setup();
            renderMenu();
            await user.click(trigger());
            const items = await screen.findAllByRole('menuitem');
            expect(items.map((i) => i.textContent?.trim())).toEqual(['Archive']);
        });
    });

    describe('actions', () => {
        it('archives a live reply', async () => {
            const user = userEvent.setup();
            const { onStatusChange } = renderMenu();
            await user.click(trigger());
            await user.click(await screen.findByRole('menuitem', { name: /Archive/ }));
            expect(onStatusChange).toHaveBeenCalledWith('archived');
        });

        it('offers Restore instead of Archive when already archived', async () => {
            const user = userEvent.setup();
            const { onStatusChange } = renderMenu({ isArchived: true });
            await user.click(trigger());
            expect(screen.queryByRole('menuitem', { name: /Archive/ })).toBeNull();
            await user.click(await screen.findByRole('menuitem', { name: /Restore/ }));
            expect(onStatusChange).toHaveBeenCalledWith('live');
        });

        // R6: Delete was a dead button. The BFF's PATCH /replies/:id/status
        // accepts `live | archived` only, so `'deleted'` 400'd at the schema —
        // the row vanished optimistically, rolled back, and left a generic
        // "Failed to update reply status" behind. Archive is the real triage
        // action, and it's reversible.
        it('offers no Delete in either state', async () => {
            const user = userEvent.setup();
            for (const isArchived of [false, true]) {
                const { unmount } = renderMenu({ isArchived });
                await user.click(trigger());
                await screen.findByRole('menuitem');
                expect(screen.queryByRole('menuitem', { name: /Delete/i })).toBeNull();
                unmount();
            }
        });
    });

    describe('mark unread', () => {
        // Opening a reply marks it read automatically, so this is the escape
        // hatch from a write the user never asked for. Before the BFF grew
        // `DELETE /replies/:id/read` there was no control here at all, and a
        // misclick drained the Unread view permanently.
        it('offers Mark unread on a read reply', async () => {
            const user = userEvent.setup();
            const { onMarkUnread } = renderMenu({ isRead: true });
            await user.click(trigger());
            await user.click(await screen.findByRole('menuitem', { name: /Mark unread/ }));
            expect(onMarkUnread).toHaveBeenCalledTimes(1);
        });

        it('hides it on an unread reply — there is nothing to undo', async () => {
            const user = userEvent.setup();
            renderMenu({ isRead: false });
            await user.click(trigger());
            await screen.findByRole('menuitem', { name: /Archive/ });
            expect(screen.queryByRole('menuitem', { name: /Mark unread/ })).toBeNull();
        });

        it('hides it when the surface passes no handler', async () => {
            const user = userEvent.setup();
            render(<ReplyListItemMenu isArchived={false} isRead onStatusChange={vi.fn()} />);
            await user.click(trigger());
            await screen.findByRole('menuitem', { name: /Archive/ });
            expect(screen.queryByRole('menuitem', { name: /Mark unread/ })).toBeNull();
        });

        it('stays available on an archived reply', async () => {
            // Archived and read are independent axes — triaging a reply out of
            // the inbox shouldn't strip the read-state undo.
            const user = userEvent.setup();
            const { onMarkUnread } = renderMenu({ isArchived: true, isRead: true });
            await user.click(trigger());
            await user.click(await screen.findByRole('menuitem', { name: /Mark unread/ }));
            expect(onMarkUnread).toHaveBeenCalledTimes(1);
        });
    });

    describe('event isolation from the surrounding row', () => {
        // The menu lives inside a `role="button"` row that selects on click, and
        // React propagates through portals via the React tree — so a leaked
        // click would open the reply as a side effect of using its menu.
        it('does not bubble the trigger click to the row', () => {
            const onRowClick = vi.fn();
            render(
                <div role="button" tabIndex={0} onClick={onRowClick}>
                    <ReplyListItemMenu isArchived={false} isRead={false} onStatusChange={vi.fn()} />
                </div>,
            );
            fireEvent.click(trigger());
            expect(onRowClick).not.toHaveBeenCalled();
        });

        it('does not bubble a menu-item click to the row', async () => {
            const user = userEvent.setup();
            const onRowClick = vi.fn();
            const onStatusChange = vi.fn();
            render(
                <div role="button" tabIndex={0} onClick={onRowClick}>
                    <ReplyListItemMenu isArchived={false} isRead={false} onStatusChange={onStatusChange} />
                </div>,
            );
            await user.click(trigger());
            await user.click(await screen.findByRole('menuitem', { name: /Archive/ }));

            expect(onStatusChange).toHaveBeenCalledWith('archived');
            expect(onRowClick).not.toHaveBeenCalled();
        });
    });
});
