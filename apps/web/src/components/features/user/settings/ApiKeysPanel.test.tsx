import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import ApiKeysPanel, { type ApiKeyView } from './ApiKeysPanel';
import { getSettingsSection, settingsItemsFor } from 'shared/types/settings';

/**
 * The API keys panel: the secret appears once after creation, the list never
 * carries one, and revoke calls the right endpoint.
 */

const getData = vi.fn();
const postData = vi.fn();
const deleteData = vi.fn();

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({ getData, postData, deleteData }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const item = settingsItemsFor(getSettingsSection('developers'), 'web').find((i) => i.id === 'api-keys')!;

const liveKey: ApiKeyView = {
  id: 'k1',
  name: 'Laptop script',
  hint: 'abcd',
  createdAt: '2026-10-01T00:00:00.000Z',
  lastUsedAt: null,
  revokedAt: null,
};

async function renderPanel() {
  await act(async () => {
    render(<ApiKeysPanel item={item} />);
  });
}

describe('ApiKeysPanel', () => {
  beforeEach(() => {
    getData.mockResolvedValue({ items: [liveKey] });
  });

  it('is registered for web only', () => {
    expect(item).toBeDefined();
    expect(item.platforms).toEqual(['web']);
  });

  it('lists keys by name and hint, never a secret', async () => {
    await renderPanel();
    expect(getData).toHaveBeenCalledWith('/users/me/api-keys');
    expect(screen.getByText('Laptop script')).toBeInTheDocument();
    expect(screen.getByText('…abcd')).toBeInTheDocument();
    expect(screen.getByText(/never used/)).toBeInTheDocument();
  });

  it('shows a new key once, then hides it', async () => {
    postData.mockResolvedValue({ ...liveKey, id: 'k2', name: 'CI', key: 'vpk_secret-value' });
    await renderPanel();

    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'CI' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    });

    expect(postData).toHaveBeenCalledWith('/users/me/api-keys', { name: 'CI' });
    expect(screen.getByText('vpk_secret-value')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('vpk_secret-value')).not.toBeInTheDocument();
  });

  it('revokes after confirming', async () => {
    deleteData.mockResolvedValue({ id: 'k1' });
    await renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    const confirmBtn = await screen.findByRole('button', { name: 'Revoke key' });
    await act(async () => {
      fireEvent.click(confirmBtn);
    });
    await waitFor(() => expect(deleteData).toHaveBeenCalledWith('/users/me/api-keys/k1'));
  });
});
