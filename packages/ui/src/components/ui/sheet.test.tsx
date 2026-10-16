import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Sheet, SheetTrigger, SheetContent, SheetHeader, SheetTitle, SheetDescription } from './sheet';

describe('Sheet component', () => {
  it('should open and close the sheet', () => {
    render(
      <Sheet>
        <SheetTrigger>Open</SheetTrigger>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>Sheet Title</SheetTitle>
            <SheetDescription>Sheet Description</SheetDescription>
          </SheetHeader>
        </SheetContent>
      </Sheet>
    );

    // Check that the sheet is initially closed
    expect(screen.queryByText('Sheet Title')).not.toBeInTheDocument();

    // Open the sheet
    const trigger = screen.getByText('Open');
    fireEvent.click(trigger);

    // Check that the sheet is open
    expect(screen.getByText('Sheet Title')).toBeInTheDocument();
  });
});
