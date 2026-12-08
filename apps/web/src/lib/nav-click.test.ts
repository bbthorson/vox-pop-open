// @vitest-environment node
import { describe, it, expect } from 'vitest';
import type React from 'react';
import { shouldHandleNavClick } from './nav-click';

/**
 * Minimal stand-in for the parts of a React mouse event this helper reads.
 * Defaults describe a plain left-click on a same-tab anchor.
 */
function clickEvent(
    overrides: Partial<{
        button: number;
        metaKey: boolean;
        ctrlKey: boolean;
        shiftKey: boolean;
        altKey: boolean;
        defaultPrevented: boolean;
        target: string;
    }> = {},
): React.MouseEvent<HTMLAnchorElement> {
    const {
        button = 0,
        metaKey = false,
        ctrlKey = false,
        shiftKey = false,
        altKey = false,
        defaultPrevented = false,
        target = '',
    } = overrides;
    return {
        button,
        metaKey,
        ctrlKey,
        shiftKey,
        altKey,
        defaultPrevented,
        currentTarget: { target },
    } as unknown as React.MouseEvent<HTMLAnchorElement>;
}

describe('shouldHandleNavClick', () => {
    it('handles a plain left-click in-app', () => {
        expect(shouldHandleNavClick(clickEvent())).toBe(true);
    });

    // S4: the whole reason the nav renders anchors. Each of these is a way a
    // user asks the *browser* to open the URL, and intercepting them would
    // silently do nothing — the failure mode of the old <button> nav.
    it.each([
        ['Cmd-click (macOS new tab)', { metaKey: true }],
        ['Ctrl-click (Windows/Linux new tab)', { ctrlKey: true }],
        ['Shift-click (new window)', { shiftKey: true }],
        ['Alt-click (download)', { altKey: true }],
    ])('leaves %s to the browser', (_label, overrides) => {
        expect(shouldHandleNavClick(clickEvent(overrides))).toBe(false);
    });

    it('leaves a non-primary button to the browser', () => {
        expect(shouldHandleNavClick(clickEvent({ button: 1 }))).toBe(false);
    });

    it('respects an explicit target', () => {
        expect(shouldHandleNavClick(clickEvent({ target: '_blank' }))).toBe(false);
        // `_self` is the default in anchor form; still ours to handle.
        expect(shouldHandleNavClick(clickEvent({ target: '_self' }))).toBe(true);
    });

    it('does not re-handle an already-prevented event', () => {
        expect(shouldHandleNavClick(clickEvent({ defaultPrevented: true }))).toBe(false);
    });
});
