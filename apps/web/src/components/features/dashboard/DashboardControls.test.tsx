import React from 'react';
import { render, screen } from '@testing-library/react';
import { DashboardControls } from './DashboardControls';
import { DASHBOARD_CONFIG, FilterType } from '@/config/dashboard';
import { vi } from 'vitest';

describe('DashboardControls', () => {
    it('renders with accessible filter buttons', () => {
        const handleSearchChange = vi.fn();
        const handleFilterChange = vi.fn();
        const currentFilter: FilterType = 'all';

        render(
            <DashboardControls
                searchQuery=""
                onSearchChange={handleSearchChange}
                filter={currentFilter}
                onFilterChange={handleFilterChange}
            />
        );

        // Check each filter button for accessibility attributes
        DASHBOARD_CONFIG.FILTERS.forEach((option) => {
            const button = screen.getByRole('button', { name: option.label });

            // Should have type="button" to prevent form submission
            expect(button).toHaveAttribute('type', 'button');

            // Should indicate state via aria-pressed or aria-current
            const isSelected = option.value === currentFilter;
            expect(button).toHaveAttribute('aria-pressed', isSelected ? 'true' : 'false');
        });
    });

    it('renders accessible clear search button', () => {
        const handleSearchChange = vi.fn();
        const handleFilterChange = vi.fn();

        render(
            <DashboardControls
                searchQuery="test"
                onSearchChange={handleSearchChange}
                filter="all"
                onFilterChange={handleFilterChange}
            />
        );

        const clearButton = screen.getByRole('button', { name: /clear search/i });
        expect(clearButton).toBeInTheDocument();
        expect(clearButton).toHaveAttribute('type', 'button');
    });
});
