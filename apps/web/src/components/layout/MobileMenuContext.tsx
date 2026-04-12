'use client';

import React, { createContext, useContext } from 'react';
import { useMobileMenuState, MobileMenuState } from '@/hooks/use-mobile-menu-state';

/**
 * Mobile Menu Context
 * 
 * Manages the state of mobile menu panels across the application.
 * Used to coordinate between AppHeader menu button and page-specific panels.
 */
const MobileMenuContext = createContext<MobileMenuState | undefined>(undefined);

/**
 * Mobile Menu Provider Component
 * 
 * Provides mobile menu state management to child components.
 */
export const MobileMenuProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const mobileMenuState = useMobileMenuState();

  return (
    <MobileMenuContext.Provider value={mobileMenuState}>
      {children}
    </MobileMenuContext.Provider>
  );
};

/**
 * Hook to use the mobile menu context
 * 
 * @returns Mobile menu context value
 * @throws Error if used outside of MobileMenuProvider
 */
export const useMobileMenu = (): MobileMenuState => {
  const context = useContext(MobileMenuContext);
  if (context === undefined) {
    throw new Error('useMobileMenu must be used within a MobileMenuProvider');
  }
  return context;
};

export default MobileMenuContext; 