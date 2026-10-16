import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CharacterCount, Field } from './field';

describe('Field', () => {
    it('ties the label to the control', () => {
        render(
            <Field label="Display name" htmlFor="dn">
                <input id="dn" />
            </Field>,
        );
        expect(screen.getByLabelText('Display name')).toHaveAttribute('id', 'dn');
    });

    it('marks optional fields in the label', () => {
        render(
            <Field label="Bio" htmlFor="bio" optional>
                <textarea id="bio" />
            </Field>,
        );
        expect(screen.getByText('(optional)')).toBeInTheDocument();
    });
});

describe('CharacterCount', () => {
    it('turns destructive at the limit, not past it', () => {
        const { rerender } = render(<CharacterCount value="abc" max={4} />);
        expect(screen.getByText('3/4').className).not.toContain('text-destructive');
        rerender(<CharacterCount value="abcd" max={4} />);
        expect(screen.getByText('4/4').className).toContain('text-destructive');
    });
});
