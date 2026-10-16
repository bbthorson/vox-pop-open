import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import ErrorBoundary from './error-boundary';

// A component that throws an error
const ProblemChild = () => {
  throw new Error('Test Error');
};

describe('ErrorBoundary component', () => {
  it('should catch an error and display the fallback UI', () => {
    // Suppress the expected error from being logged to the console
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary>
        <ProblemChild />
      </ErrorBoundary>
    );

    // Check that the fallback UI is displayed
    expect(screen.getByText(/Something went wrong/i)).toBeInTheDocument();

    // Restore the original console.error function
    consoleErrorSpy.mockRestore();
  });
});
