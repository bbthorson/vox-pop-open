import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NotesField } from './NotesField';
import { TIMING } from '@/config/timing';

/**
 * C5 — a failed save used to be swallowed to `console.error` while the
 * indicator kept reading "Saved" from an earlier success, and the debounce
 * timer was destroyed on unmount, so switching replies within a second of
 * typing discarded the edit.
 */
describe('NotesField', () => {
    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    /** Type into the textarea and run out the debounce. */
    function typeAndSettle(text: string) {
        fireEvent.change(screen.getByLabelText('Notes'), { target: { value: text } });
        act(() => {
            vi.advanceTimersByTime(TIMING.NOTES_DEBOUNCE);
        });
    }

    it('saves the debounced value once the timer elapses', async () => {
        const onSave = vi.fn().mockResolvedValue(undefined);
        render(<NotesField initialValue="" onSave={onSave} />);

        fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'ab' } });
        expect(onSave).not.toHaveBeenCalled();

        act(() => {
            vi.advanceTimersByTime(TIMING.NOTES_DEBOUNCE);
        });

        expect(onSave).toHaveBeenCalledExactlyOnceWith('ab');
        expect(await screen.findByText('Saved')).toBeDefined();
    });

    describe('failed saves', () => {
        it('shows an error instead of leaving a stale "Saved" on screen', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            // Base case resolves: after the rejection the field keeps the text
            // in its pending slot, so unmounting at the end of the test flushes
            // it once more — that retry must have an implementation to hit.
            const onSave = vi
                .fn()
                .mockResolvedValue(undefined)
                .mockResolvedValueOnce(undefined)
                .mockRejectedValueOnce(new Error('500'));
            render(<NotesField initialValue="" onSave={onSave} />);

            typeAndSettle('first');
            expect(await screen.findByText('Saved')).toBeDefined();

            typeAndSettle('second');

            // The bug: "Saved" persisted from the first success while `second`
            // was sitting unsaved.
            await waitFor(() => expect(screen.getByText("Couldn't save")).toBeDefined());
            expect(screen.queryByText('Saved')).toBeNull();
        });

        it('offers a Retry that re-sends the failed text', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            const onSave = vi
                .fn()
                .mockResolvedValue(undefined)
                .mockRejectedValueOnce(new Error('500'));
            render(<NotesField initialValue="" onSave={onSave} />);

            typeAndSettle('note');
            await waitFor(() => expect(screen.getByText("Couldn't save")).toBeDefined());

            fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

            await waitFor(() => expect(screen.getByText('Saved')).toBeDefined());
            expect(onSave).toHaveBeenCalledTimes(2);
            expect(onSave).toHaveBeenLastCalledWith('note');
        });
    });

    describe('in-flight edits on unmount', () => {
        it('flushes a pending edit instead of discarding it', () => {
            const onSave = vi.fn().mockResolvedValue(undefined);
            const { unmount } = render(<NotesField initialValue="" onSave={onSave} />);

            fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'half-typed' } });
            // Unmount inside the debounce window — this is what `key={id}` does
            // when the user clicks the next reply in the list.
            act(() => {
                vi.advanceTimersByTime(TIMING.NOTES_DEBOUNCE / 2);
            });
            unmount();

            expect(onSave).toHaveBeenCalledExactlyOnceWith('half-typed');
        });

        it('does not double-save an edit the debounce already sent', async () => {
            const onSave = vi.fn().mockResolvedValue(undefined);
            const { unmount } = render(<NotesField initialValue="" onSave={onSave} />);

            typeAndSettle('done');
            await screen.findByText('Saved');

            unmount();

            expect(onSave).toHaveBeenCalledExactlyOnceWith('done');
        });

        it('does not flush text the user backed out of', () => {
            const onSave = vi.fn().mockResolvedValue(undefined);
            const { unmount } = render(<NotesField initialValue="original" onSave={onSave} />);

            const textarea = screen.getByLabelText('Notes');
            fireEvent.change(textarea, { target: { value: 'original typo' } });
            fireEvent.change(textarea, { target: { value: 'original' } });
            unmount();

            expect(onSave).not.toHaveBeenCalled();
        });
    });
});
