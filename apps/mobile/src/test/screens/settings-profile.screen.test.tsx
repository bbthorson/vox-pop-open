import { fireEvent, render, screen } from '@testing-library/react';
import { Linking } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProfileSettingsScreen } from '@/components/settings/ProfileSettingsScreen';

/**
 * Public profile — the live-page link. Mobile has no live preview, so this link
 * is the only way to see an edit's result; it opens the SAVED handle.
 */

const state = vi.hoisted(() => ({ profile: null as unknown }));

vi.mock('expo-image-picker', () => ({}));
vi.mock('@/services/profile', () => ({ uploadAvatar: vi.fn() }));
vi.mock('@/hooks/use-profile', () => ({
    useProfile: () => ({ data: state.profile, isLoading: false, isError: false, refetch: vi.fn() }),
    useSaveProfile: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useHandleAvailability: () => 'idle',
}));

function profile(overrides: Record<string, unknown> = {}) {
    return {
        id: 'u1',
        handle: 'brendan',
        displayName: 'Brendan',
        avatarUrl: null,
        bio: '',
        website: '',
        links: [],
        showBlueskyPublicly: false,
        tier: 'free',
        ...overrides,
    };
}

beforeEach(() => {
    state.profile = profile();
});

describe('public profile settings', () => {
    it('opens the live page at the saved handle', () => {
        const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
        render(<ProfileSettingsScreen />);
        fireEvent.click(screen.getByTestId('profile-view-public-page'));
        expect(open).toHaveBeenCalledWith(expect.stringMatching(/\/@brendan$/));
    });

    it('offers no live page before a handle is saved', () => {
        state.profile = profile({ handle: null });
        render(<ProfileSettingsScreen />);
        expect(screen.queryByTestId('profile-view-public-page')).toBeNull();
        expect(screen.getByText('Set your handle')).toBeDefined();
    });
});
