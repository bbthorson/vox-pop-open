import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { router } from '../expo-router-stub';
import SettingsScreen from '../../../app/settings';

/**
 * Settings hub — an identity header, then the registry's groups. Organizations
 * is listed only to a member.
 */

const state = vi.hoisted(() => ({
    profile: null as unknown,
    organizations: [] as unknown[] | undefined,
    organizationsFailed: false,
}));

vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ signOut: vi.fn() }) }));
vi.mock('@/hooks/use-sync', () => ({ useStuckWriteCount: () => 0 }));
vi.mock('@/hooks/use-profile', () => ({ useProfile: () => ({ data: state.profile }) }));
vi.mock('@/hooks/use-account', () => ({
    useOrganizations: () => ({ data: state.organizations, isError: state.organizationsFailed }),
}));

beforeEach(() => {
    state.profile = { handle: 'brendan', displayName: 'Brendan', avatarUrl: null, tier: 'free' };
    state.organizations = [];
    state.organizationsFailed = false;
});

describe('settings hub', () => {
    it('shows who you are, with a link to the public page', () => {
        render(<SettingsScreen />);
        const header = screen.getByTestId('settings-identity');
        expect(within(header).getByText('Brendan')).toBeDefined();
        expect(within(header).getByText('@brendan')).toBeDefined();
        expect(screen.getByTestId('settings-public-profile-link')).toBeDefined();
    });

    it('leaves the public page link off without a handle', () => {
        state.profile = { handle: null, displayName: 'Brendan', avatarUrl: null, tier: 'free' };
        render(<SettingsScreen />);
        expect(screen.queryByTestId('settings-public-profile-link')).toBeNull();
    });

    it('sorts rows into groups: Account under You, no Developers on mobile', () => {
        render(<SettingsScreen />);
        const you = screen.getByTestId('settings-group-you');
        expect(within(you).getByTestId('settings-section-profile')).toBeDefined();
        expect(within(you).getByTestId('settings-section-account')).toBeDefined();
        expect(within(you).getByTestId('settings-section-notifications')).toBeDefined();
        const inbound = screen.getByTestId('settings-group-inbound');
        expect(within(inbound).getByTestId('settings-section-calls')).toBeDefined();
        expect(screen.queryByTestId('settings-group-integrations')).toBeNull();
    });

    it('marks Phone & voicemail Creator Pro for a free account', () => {
        render(<SettingsScreen />);
        expect(screen.getByTestId('settings-lock-calls').textContent).toContain('Creator Pro');
        expect(screen.queryByTestId('settings-lock-profile')).toBeNull();
    });

    it('drops the lock for Creator Pro', () => {
        state.profile = { handle: 'brendan', displayName: 'Brendan', avatarUrl: null, tier: 'creator_pro' };
        render(<SettingsScreen />);
        expect(screen.queryByTestId('settings-lock-calls')).toBeNull();
    });

    it('lists Organizations only to a member', () => {
        render(<SettingsScreen />);
        expect(screen.queryByTestId('settings-section-organizations')).toBeNull();
    });

    it('opens Organizations for a member', () => {
        state.organizations = [{ id: 'o1', name: 'Acme', slug: 'acme', role: 'admin' }];
        render(<SettingsScreen />);
        fireEvent.click(screen.getByTestId('settings-section-organizations'));
        expect(router.push).toHaveBeenCalledWith('/settings/organizations');
    });

    it('keeps Organizations reachable when the list fails to load', () => {
        state.organizations = undefined;
        state.organizationsFailed = true;
        render(<SettingsScreen />);
        expect(screen.getByTestId('settings-section-organizations')).toBeDefined();
    });
});
