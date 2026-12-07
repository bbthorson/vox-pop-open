import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SettingsItemDescriptor } from 'shared/types/settings';
import InboundWebhooksPanel, { type InboundWebhookView } from './InboundWebhooksPanel';

const getData = vi.fn();
const postData = vi.fn();
const deleteData = vi.fn();

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({ getData, postData, deleteData }),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const ITEM: SettingsItemDescriptor = {
  id: 'inbound-webhooks',
  label: 'Inbound webhooks',
  blurb: 'Push audio from your own phone number, PBX, or script straight to your inbox.',
  icon: 'link',
  comingSoon: false,
  platforms: ['web'],
  feature: 'inbox.inbound-webhooks',
};

const SAMPLE: InboundWebhookView = {
  id: 'wh-1',
  name: 'My Telnyx hotline',
  promptId: null,
  ingestUrl: 'https://api.voxpop.audio/api/v1/ingest/wh-1',
  hint: 'ab12',
  createdAt: '2026-12-06T00:00:00.000Z',
  lastUsedAt: null,
  revokedAt: null,
};

describe('InboundWebhooksPanel', () => {
  beforeEach(() => {
    getData.mockImplementation(async (path: string) => {
      if (path.startsWith('/prompts')) return { items: [{ id: 'p-1', title: 'Main Hotline' }] };
      return { items: [] };
    });
    postData.mockResolvedValue({ ...SAMPLE, token: 'vpwh_secret_token_ab12' });
    deleteData.mockResolvedValue({ revoked: true });
  });

  it('creates a webhook and reveals the one-time token, ingest URL, and curl snippet', async () => {
    render(<InboundWebhooksPanel item={ITEM} />);
    await screen.findByText(/No inbound webhooks yet/i);

    fireEvent.change(screen.getByLabelText('Inbound webhook label'), {
      target: { value: 'My Telnyx hotline' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create webhook' }));

    await waitFor(() => {
      expect(screen.getByText('vpwh_secret_token_ab12')).toBeDefined();
    });
    expect(screen.getByText('https://api.voxpop.audio/api/v1/ingest/wh-1')).toBeDefined();
    expect(postData).toHaveBeenCalledWith('/users/me/inbound-webhooks', {
      name: 'My Telnyx hotline',
      promptId: null,
    });
  });

  it('lists existing webhooks and allows revoking one', async () => {
    getData.mockImplementation(async (path: string) => {
      if (path.startsWith('/prompts')) return { items: [] };
      return { items: [SAMPLE] };
    });

    render(<InboundWebhooksPanel item={ITEM} />);
    await screen.findByText('My Telnyx hotline');
    expect(screen.getByText('https://api.voxpop.audio/api/v1/ingest/wh-1')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke webhook' }));

    await waitFor(() => {
      expect(deleteData).toHaveBeenCalledWith('/users/me/inbound-webhooks/wh-1');
    });
  });
});
