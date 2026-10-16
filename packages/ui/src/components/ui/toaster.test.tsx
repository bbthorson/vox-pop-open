import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Toaster } from './toaster';
import { toast } from 'sonner';

describe('Toaster component', () => {
  it('should render a toast when one is created', async () => {
    render(<Toaster />);

    // Create a toast
    toast('Test Toast');

    // Check that the toast is rendered
    expect(await screen.findByText('Test Toast')).toBeInTheDocument();
  });
});
