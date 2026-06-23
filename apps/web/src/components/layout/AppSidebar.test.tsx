import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { AppSidebar } from './AppSidebar';
import { TooltipProvider } from '@vox-pop/ui/components/ui/tooltip';
import { DashboardTabProvider } from '@/contexts/DashboardTabContext';

const switchTab = vi.fn();

function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <DashboardTabProvider value={{ activeTab: 'replies', switchTab, resetNonce: 0 }}>
      <TooltipProvider>
        {children}
      </TooltipProvider>
    </DashboardTabProvider>
  );
}

describe('AppSidebar', () => {
  it('renders with standardized data-testids', () => {
    render(<AppSidebar />, { wrapper: Wrapper });
    expect(screen.getByTestId('sidebar-container')).toBeDefined();
    expect(screen.getByTestId('sidebar-logo')).toBeDefined();
    expect(screen.getByTestId('sidebar-nav-link-replies')).toBeDefined();
    expect(screen.getByTestId('sidebar-nav-link-relationships')).toBeDefined();
  });

  it('calls switchTab when a nav button is clicked', () => {
    render(<AppSidebar />, { wrapper: Wrapper });
    const relationshipsButton = screen.getByTestId('sidebar-nav-link-relationships');

    fireEvent.click(relationshipsButton);

    expect(switchTab).toHaveBeenCalledWith('relationships');
  });
});
