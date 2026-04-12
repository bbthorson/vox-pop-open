import { useState, useCallback } from 'react';

export interface MobileMenuState {
    isMobileMenuOpen: boolean;
    toggleMobileMenu: () => void;
    openMobileMenu: () => void;
    closeMobileMenu: () => void;
}

export function useMobileMenuState(): MobileMenuState {
    const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

    const toggleMobileMenu = useCallback(() => {
        setIsMobileMenuOpen(prev => !prev);
    }, []);

    const openMobileMenu = useCallback(() => {
        setIsMobileMenuOpen(true);
    }, []);

    const closeMobileMenu = useCallback(() => {
        setIsMobileMenuOpen(false);
    }, []);

    return {
        isMobileMenuOpen,
        toggleMobileMenu,
        openMobileMenu,
        closeMobileMenu
    };
}
