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
    expect(screen.getByTestId('mobile-nav-link-relationships')).toBeDefined();
  });

  it('calls switchTab when a nav button is clicked', () => {
    render(<MobileBottomNav />, { wrapper: Wrapper });
    const relationshipsButton = screen.getByTestId('mobile-nav-link-relationships');

    fireEvent.click(relationshipsButton);

    expect(switchTab).toHaveBeenCalledWith('relationships');
  });
});
