import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { ReplyView } from 'shared/types/views';
import { ReplyListItem } from './ReplyListItem';

vi.mock('@vox-pop/embed-ui', () => ({
    HairlineRipple: () => <div data-testid="ripple" />,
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
