import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { AdminVolumeSchema } from 'shared/api-codecs';
import { VolumeBand } from './_volume-band';

const counts = (posts: number, prompts: number) => ({ posts, prompts, replies: posts - prompts });

/** Built through the shared schema, so the fixture cannot drift from the contract. */
const volume = (appLayer: { replies: number } | null) =>
    AdminVolumeSchema.parse({
        antiphony: {
            posts: { totals: counts(12, 4), windows: { last24h: counts(1, 0), last7d: counts(3, 1) } },
            remotePosts: { totals: counts(3, 1), windows: { last24h: counts(0, 0), last7d: counts(2, 1) } },
            asOf: '2026-11-11T00:00:00.000Z',
        },
        appLayer,
    });

describe('VolumeBand', () => {
    it('shows hosted totals and windows, the remote line, and the app-layer comparison', () => {
        render(<VolumeBand volume={volume({ replies: 9 })} />);

        expect(screen.getByRole('rowheader', { name: 'All time' })).toBeDefined();
        expect(screen.getByRole('rowheader', { name: 'Last 24h' })).toBeDefined();
        expect(screen.getByRole('rowheader', { name: 'Last 7d' })).toBeDefined();
        expect(screen.getByText(/Remote posts \(registered\): 3/)).toBeDefined();
        // Prompts across both: 4 hosted + 1 remote. Replies: 8 + 2 = 10, app knows 9.
        expect(screen.getByText('Prompts at Antiphony').nextSibling?.textContent).toBe('5');
        expect(screen.getByText('Replies at Antiphony').nextSibling?.textContent).toBe('10');
        expect(screen.getByText('Replies the app knows').nextSibling?.textContent).toBe('9');
        expect(screen.getByText('Reply gap').nextSibling?.textContent).toBe('1');
        expect(screen.getByText(/Antiphony counts as of/)).toBeDefined();
    });

    it('says the app-layer half is unavailable rather than comparing against nothing', () => {
        render(<VolumeBand volume={volume(null)} />);

        expect(screen.queryByText('Reply gap')).toBeNull();
        expect(screen.getByText(/reply count is unavailable/)).toBeDefined();
    });

    it('renders unavailable, never zeroes, when the band is null', () => {
        render(<VolumeBand volume={null} />);

        expect(screen.getByText(/Volume counts are unavailable/)).toBeDefined();
        expect(screen.queryByRole('table')).toBeNull();
    });

    it('says an older BFF does not report the band', () => {
        render(<VolumeBand volume={undefined} />);

        expect(screen.getByText(/not reported by this BFF/)).toBeDefined();
    });
});
