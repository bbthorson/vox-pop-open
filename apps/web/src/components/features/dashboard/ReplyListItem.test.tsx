import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReplyView } from 'shared/types/views';
import { ReplyListItem } from './ReplyListItem';

vi.mock('@vox-pop/brand-ui', () => ({
    HairlineRipple: () => <div data-testid="ripple" />,
}));

// `useReducedMotion` reads a media query jsdom does not implement, so it is
// stubbed through a hoisted holder the R12 tests below flip per case. Defaults
// to false — the motion-allowed path every other test in this file assumes.
const motion = vi.hoisted(() => ({ reduced: false as boolean | null }));
vi.mock('framer-motion', () => ({
    useReducedMotion: () => motion.reduced,
}));

function makeReply(transcription: string): ReplyView {
    return {
        record: {
            id: 'r-1',
            promptId: 'p-1',
            authorId: 'u-2',
            status: 'live',
            audioUrl: 'https://x/a.mp3',
            createdAt: new Date('2026-07-01'),
        },
        author: { id: 'u-2', handle: 'bob' },
        transcription,
        isRead: false,
    } as unknown as ReplyView;
}

function renderRow(transcription: string, highlightText?: string) {
    return render(
        <ReplyListItem
            reply={makeReply(transcription)}
            index={0}
            isSelected={false}
            isPlaying={false}
            onSelect={vi.fn()}
            onTogglePlay={vi.fn()}
            highlightText={highlightText}
        />,
    );
}

/** Text of every <mark> in the row, in document order. */
function marks(container: HTMLElement) {
    return Array.from(container.querySelectorAll('mark')).map((m) => m.textContent);
}

describe('ReplyListItem search highlighting', () => {
    // The R4 regression. The old implementation called `regex.test(part)` with a
    // /g regex, whose `lastIndex` advances between calls — so the second and
    // later occurrences of a term searched from past their own end, returned
    // false, and rendered unhighlighted.
    it('highlights every occurrence, not every other one', () => {
        const { container } = renderRow('foo bar foo baz foo', 'foo');
        expect(marks(container)).toEqual(['foo', 'foo', 'foo']);
    });

    it('highlights a single occurrence', () => {
        const { container } = renderRow('hello world', 'world');
        expect(marks(container)).toEqual(['world']);
    });

    it('matches case-insensitively while preserving the original casing', () => {
        const { container } = renderRow('Foo and foo and FOO', 'foo');
        expect(marks(container)).toEqual(['Foo', 'foo', 'FOO']);
    });

    it('handles adjacent occurrences', () => {
        const { container } = renderRow('abab', 'ab');
        expect(marks(container)).toEqual(['ab', 'ab']);
    });

    it('escapes regex metacharacters in the query', () => {
        const { container } = renderRow('costs $5 and $5 again', '$5');
        expect(marks(container)).toEqual(['$5', '$5']);
    });

    it('renders the full transcript regardless of how it was split', () => {
        const { container } = renderRow('foo bar foo', 'foo');
        expect(container.textContent).toContain('foo bar foo');
    });

    it('does not highlight below the 2-character threshold', () => {
        const { container } = renderRow('a b a b', 'a');
        expect(marks(container)).toEqual([]);
    });

    it('renders plain text when no highlight is supplied', () => {
        const { container } = renderRow('nothing to highlight');
        expect(marks(container)).toEqual([]);
        expect(screen.getByText('nothing to highlight')).toBeDefined();
    });

    it('renders no marks when the term is absent', () => {
        const { container } = renderRow('nothing matches here', 'zzz');
        expect(marks(container)).toEqual([]);
    });
});

describe('ReplyListItem entrance animation (R12)', () => {
    afterEach(() => {
        motion.reduced = false;
    });

    /** The animation wrapper: the outer <div> the row is nested inside. */
    function wrapper(container: HTMLElement) {
        return container.firstChild as HTMLElement;
    }

    it('staggers the entrance when motion is allowed', () => {
        motion.reduced = false;
        const { container } = render(
            <ReplyListItem
                reply={makeReply('hello')}
                index={3}
                isSelected={false}
                isPlaying={false}
                onSelect={vi.fn()}
                onTogglePlay={vi.fn()}
            />,
        );
        const el = wrapper(container);
        expect(el.className).toContain('animate-in');
        expect(el.style.animationDelay).not.toBe('');
    });

    // July audit R12. The entrance is plain CSS (`animate-in`), not
    // framer-motion, so `useReducedMotion()` did not suppress it the way it
    // does HairlineRipple — the row animated regardless of the OS setting.
    it('drops the entrance animation entirely under reduced motion', () => {
        motion.reduced = true;
        const { container } = render(
            <ReplyListItem
                reply={makeReply('hello')}
                index={3}
                isSelected={false}
                isPlaying={false}
                onSelect={vi.fn()}
                onTogglePlay={vi.fn()}
            />,
        );
        const el = wrapper(container);
        expect(el.className).not.toContain('animate-in');
        expect(el.className).not.toContain('slide-in-from-left-2');
        // The delay must go too: `fill-mode: both` holds a pre-animation row
        // invisible, so keeping the delay on a row that no longer animates
        // would blank it for up to STAGGER_MAX ms — a worse bug than the one
        // being fixed.
        expect(el.style.animationDelay).toBe('');
        expect(el.style.animationFillMode).toBe('');
    });

    // `useReducedMotion()` returns null before it has resolved; the component
    // coerces with `?? false`, so an unresolved hook must animate rather than
    // blank the list on first paint.
    it('treats an unresolved preference as motion-allowed', () => {
        motion.reduced = null;
        const { container } = render(
            <ReplyListItem
                reply={makeReply('hello')}
                index={1}
                isSelected={false}
                isPlaying={false}
                onSelect={vi.fn()}
                onTogglePlay={vi.fn()}
            />,
        );
        expect(wrapper(container).className).toContain('animate-in');
    });
});
