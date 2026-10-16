import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Chip } from './chip';

describe('Chip', () => {
    it('renders a static chip as plain text, not a control', () => {
        render(<Chip>Positive</Chip>);
        expect(screen.getByText('Positive').tagName).toBe('SPAN');
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('makes the whole removable chip the clear control', () => {
        const onRemove = vi.fn();
        render(
            <Chip variant="removable" onRemove={onRemove} removeLabel="Remove tag news">
                news
            </Chip>,
        );
        const button = screen.getByRole('button', { name: 'Remove tag news' });
        fireEvent.click(screen.getByText('news'));
        expect(onRemove).toHaveBeenCalledTimes(1);
        expect(button).toHaveAttribute('type', 'button');
    });

    it('exposes a toggle chip as aria-pressed and flips it', () => {
        const onPressedChange = vi.fn();
        const { rerender } = render(
            <Chip variant="toggle" pressed={false} onPressedChange={onPressedChange}>
                Prompt
            </Chip>,
        );
        const button = screen.getByRole('button', { name: 'Prompt' });
        expect(button).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(button);
        expect(onPressedChange).toHaveBeenCalledWith(true, expect.anything());

        rerender(
            <Chip variant="toggle" pressed onPressedChange={onPressedChange}>
                Prompt
            </Chip>,
        );
        expect(button).toHaveAttribute('aria-pressed', 'true');
        expect(button.className).toContain('bg-primary/15');
    });
});
