import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { FeatureUpsell } from './FeatureUpsell';

describe('FeatureUpsell', () => {
    it('renders the card variant with honest coming-soon copy and a link to the pricing breakdown', () => {
        render(<FeatureUpsell feature="enrichment.ai-metadata" />);

        expect(screen.getByText('Creator Pro · Coming soon')).toBeDefined();
        expect(screen.getByText('AI insights')).toBeDefined();
        expect(screen.getByText(/Creator Pro isn’t on sale yet\./)).toBeDefined();
        const link = screen.getByRole('link', { name: 'See what’s included →' });
        expect(link.getAttribute('href')).toBe(`${APP_CONFIG.PUBLIC_BASE_URL}/pricing`);
    });

    it('renders the inline variant with coming-soon copy', () => {
        render(<FeatureUpsell feature="audio.voice-isolation" variant="inline" />);

        expect(screen.getByText(/Voice isolation is part of/)).toBeDefined();
        expect(screen.getByText(/\(coming soon\)\./)).toBeDefined();
        const link = screen.getByRole('link', { name: 'Creator Pro' });
        expect(link.getAttribute('href')).toBe(`${APP_CONFIG.PUBLIC_BASE_URL}/pricing`);
    });
});
