import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { MobileBottomNav } from './MobileBottomNav';
import { DashboardTabProvider } from '@/contexts/DashboardTabContext';

const switchTab = vi.fn();

function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <DashboardTabProvider value={{ activeTab: 'replies', switchTab, resetNonce: 0 }}>
      {children}
    </DashboardTabProvider>
  );
}

describe('MobileBottomNav', () => {
  it('renders with standardized data-testids', () => {
    render(<MobileBottomNav />, { wrapper: Wrapper });
    expect(screen.getByTestId('mobile-nav-container')).toBeDefined();
    expect(screen.getByTestId('mobile-nav-link-replies')).toBeDefined();
    expect(screen.getByTestId('mobile-nav-link-people')).toBeDefined();
  });

  it('calls switchTab when a nav button is clicked', () => {
    render(<MobileBottomNav />, { wrapper: Wrapper });
    const peopleButton = screen.getByTestId('mobile-nav-link-people');

    fireEvent.click(peopleButton);

    expect(switchTab).toHaveBeenCalledWith('people');
  });
});
