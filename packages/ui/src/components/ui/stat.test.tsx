import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Stat } from './stat';

describe('Stat', () => {
    it('renders the value', () => {
        render(<Stat label="Replies" value={12} />);
        expect(screen.getByText('12')).toBeInTheDocument();
    });

    it('renders an unknown value as an em dash, not zero', () => {
        render(<Stat label="Reply rate" value={null} />);
        expect(screen.getByLabelText('Reply rate unknown')).toHaveTextContent('—');
    });

    it('keeps a real zero', () => {
        render(<Stat label="Views" value={0} />);
        expect(screen.getByText('0')).toBeInTheDocument();
    });
});
