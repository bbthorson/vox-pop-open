import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import CallRoutingSettings from './CallRoutingSettings';
import type { VoicemailPromptCandidate } from 'shared/types/voicemail';

/**
 * Call routing, the greeting picker and the keypad editor — none of which had a
 * test before the settings cleanup.
 *
 * The headline behaviour pinned here is the **single read**: the picker and the
 * keypad editor are two views of one `/users/me/voicemail` document, and each
 * used to fetch it for itself. Two GETs for one render is the kind of thing that
 * comes back the moment someone moves a component, so it gets a test rather than
 * a comment.
 */

const getData = vi.fn();
const putData = vi.fn();

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({ getData, putData }),
}));

// Both are independently fetching components with their own surface; this file
// is about the screen that composes them.
vi.mock('../CallForwardingSetup', () => ({ default: () => <div>call-forwarding</div> }));

const PROMPTS: VoicemailPromptCandidate[] = [
  { id: 'p1', title: 'Ask me anything', status: 'live', createdAt: 2 },
  { id: 'p2', title: 'Older question', status: 'live', createdAt: 1 },
];

function renderScreen(prompts: VoicemailPromptCandidate[] = PROMPTS) {
  return act(async () => {
    render(<CallRoutingSettings handle="brad" prompts={prompts} />);
  });
}

describe('CallRoutingSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getData.mockResolvedValue({ defaultPromptId: null, extensions: {} });
  });

  it('reads /users/me/voicemail exactly once for both the picker and the keypad editor', async () => {
    await renderScreen();

    const voicemailReads = getData.mock.calls.filter(([path]) => path === '/users/me/voicemail');
    expect(voicemailReads).toHaveLength(1);
  });

  it('renders the SIP address from the handle', async () => {
    await renderScreen();
    expect(screen.getByText(/^sip:brad@/)).toBeDefined();
  });

  it('falls back to a placeholder in the SIP address when there is no handle', async () => {
    await act(async () => {
      render(<CallRoutingSettings handle={null} prompts={PROMPTS} />);
    });
    expect(screen.getByText(/^sip:username@/)).toBeDefined();
  });

  it('has no "On the roadmap" group — nothing web-facing is registered unbuilt', async () => {
    await renderScreen();

    // No descriptor is `comingSoon` any more (screening, the last one, shipped
    // on mobile), so the group this screen used to carry could never render. If a web-facing
    // capability is ever registered unbuilt, this is the test to change.
    expect(screen.queryByText('On the roadmap')).toBeNull();
  });

  it('survives a failed read by rendering the unconfigured state, not an error', async () => {
    getData.mockRejectedValue(new Error('offline'));
    await renderScreen();

    // The fallback the readout describes is what telephony does anyway.
    await waitFor(() => expect(screen.getByText(/Callers respond to your latest prompt/)).toBeDefined());
  });

  describe('greeting picker', () => {
    it('reads out the latest prompt when nothing is pinned', async () => {
      await renderScreen();

      expect(screen.getByText('Callers respond to your latest prompt')).toBeDefined();
      // Named in the readout AND in its own keypad row, so this is getAllByText.
      expect(screen.getAllByText('Ask me anything').length).toBeGreaterThan(0);
    });

    it('reads out the pinned prompt when one is set', async () => {
      getData.mockResolvedValue({ defaultPromptId: 'p2', extensions: {} });
      await renderScreen();

      expect(screen.getByText('Callers respond to your pinned prompt')).toBeDefined();
    });

    it('warns when a pin no longer resolves', async () => {
      getData.mockResolvedValue({ defaultPromptId: 'deleted-prompt', extensions: {} });
      await renderScreen();

      // The caller experience changed under the user and nothing else says so.
      expect(screen.getByText(/pinned prompt is gone/)).toBeDefined();
    });

    it('tells the user there is nothing to answer with when they have no prompts', async () => {
      await renderScreen([]);

      expect(screen.getByText('No prompt to answer with yet')).toBeDefined();
    });
  });

  describe('keypad editor', () => {
    it('seeds each row from the extensions half of the same read', async () => {
      // Keyed by digits → prompt id: that is the lookup the IVR does on every
      // call (`extensionForPrompt` walks the inverse for the dashboard).
      getData.mockResolvedValue({ defaultPromptId: null, extensions: { '11': 'p1' } });
      await renderScreen();

      const input = screen.getByLabelText('Keypad code for Ask me anything') as HTMLInputElement;
      expect(input.value).toBe('11');
    });

    it('saves a code through PUT /users/me/voicemail/extension', async () => {
      await renderScreen();
      putData.mockResolvedValue({ promptId: 'p1', extension: '42' });

      const input = screen.getByLabelText('Keypad code for Ask me anything');
      await act(async () => {
        fireEvent.change(input, { target: { value: '42' } });
      });
      await act(async () => {
        fireEvent.click(screen.getByText('Save'));
      });

      expect(putData).toHaveBeenCalledWith('/users/me/voicemail/extension', {
        promptId: 'p1',
        extension: '42',
      });
    });

    it('rejects a code another prompt already answers to, before spending a request', async () => {
      getData.mockResolvedValue({ defaultPromptId: null, extensions: { '42': 'p2' } });
      await renderScreen();

      await act(async () => {
        fireEvent.change(screen.getByLabelText('Keypad code for Ask me anything'), {
          target: { value: '42' },
        });
      });

      expect(screen.getByText('Another prompt already answers to that code.')).toBeDefined();
      expect(putData).not.toHaveBeenCalled();
    });

    it('offers nothing to edit when the user has no prompts', async () => {
      await renderScreen([]);

      expect(screen.getByText(/Publish a prompt and you can give it a keypad code/)).toBeDefined();
    });
  });
});
