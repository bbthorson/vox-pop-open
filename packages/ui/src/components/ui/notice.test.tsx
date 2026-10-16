import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Notice } from './notice';

describe('Notice', () => {
    it('announces destructive notices as alerts and the rest as status', () => {
        const { rerender } = render(<Notice tone="destructive">Upload failed</Notice>);
        expect(screen.getByRole('alert')).toHaveTextContent('Upload failed');
        rerender(<Notice tone="warning">Set your handle</Notice>);
        expect(screen.getByRole('status')).toHaveTextContent('Set your handle');
    });

    it('renders a dismiss button only when dismissable', () => {
        const onDismiss = vi.fn();
        const { rerender } = render(<Notice title="Live">Body</Notice>);
        expect(screen.queryByRole('button')).toBeNull();
        rerender(
            <Notice title="Live" onDismiss={onDismiss} dismissLabel="Dismiss share suggestion">
                Body
            </Notice>,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss share suggestion' }));
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('never colors body text with the tone', () => {
        render(<Notice tone="warning" title="Heads up">Readable body</Notice>);
        expect(screen.getByText('Readable body').className).toContain('text-foreground');
    });
});
