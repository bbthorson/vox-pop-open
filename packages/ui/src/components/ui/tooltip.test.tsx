import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from './tooltip';

describe('Tooltip component', () => {
  it('should show the tooltip on mouseover', async () => {
    render(
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger>Hover me</TooltipTrigger>
          <TooltipContent>
            <p>Tooltip Content</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );

    // Check that the tooltip is initially hidden
    expect(screen.queryByText('Tooltip Content')).not.toBeInTheDocument();

    // Show the tooltip
    await userEvent.hover(screen.getByText('Hover me'));

    // Check that the tooltip is visible
    expect(await screen.findByRole('tooltip')).toBeInTheDocument();
  });
});
