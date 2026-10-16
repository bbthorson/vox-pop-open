import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { IconButton } from './icon-button';

describe('IconButton', () => {
    it('is a non-submitting button named by its aria-label', () => {
        render(
            <IconButton aria-label="Archive reply">
                <svg />
            </IconButton>,
        );
        const button = screen.getByRole('button', { name: 'Archive reply' });
        expect(button).toHaveAttribute('type', 'button');
    });

    it('tints on hover and never fills with the raw accent', () => {
        render(
            <IconButton aria-label="Share">
                <svg />
            </IconButton>,
        );
        const classes = screen.getByRole('button').className.split(/\s+/);
        expect(classes).toContain('hover:bg-primary/10');
        expect(classes).not.toContain('hover:bg-accent');
    });
});
