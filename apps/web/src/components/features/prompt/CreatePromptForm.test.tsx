import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import CreatePromptForm from './CreatePromptForm';
import { usePromptCreation } from '@/hooks/use-prompt-creation';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
  }),
}));

vi.mock('@/hooks/use-prompt-creation', () => ({
  usePromptCreation: vi.fn(),
}));

const mockViewerTier = vi.fn(() => ({ tier: 'free', isCreatorPro: false, isLoading: false }));
vi.mock('@/hooks/use-viewer-tier', () => ({
  useViewerTier: () => mockViewerTier(),
}));

vi.mock('idb-keyval', () => ({
  get: vi.fn(() => Promise.resolve(null)),
  set: vi.fn(() => Promise.resolve()),
}));

const baseMockState = {
  audioBlob: null,
  isLoading: false,
  isRecording: false,
  title: '',
  description: '',
  error: null,
  promptSubmitted: false,
  newPromptId: null,
  setAsGreeting: false,
  denoise: false,
  denoiseRefused: false,
};

const baseMockActions = {
  startRecording: vi.fn(),
  stopRecording: vi.fn(),
  setAudioBlob: vi.fn(),
  setTitle: vi.fn(),
  setDescription: vi.fn(),
  handleSubmitPrompt: vi.fn(),
  reset: vi.fn(),
  setAsGreeting: vi.fn(),
  setDenoise: vi.fn(),
};

describe('CreatePromptForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockViewerTier.mockReturnValue({ tier: 'free', isCreatorPro: false, isLoading: false });
  });

  describe('noise removal (audio.voice-isolation)', () => {
    const withRecording = (state: Partial<typeof baseMockState> = {}) =>
      vi.mocked(usePromptCreation).mockReturnValue({
        state: { ...baseMockState, audioBlob: new Blob([''], { type: 'audio/webm' }), title: 'Test Title', ...state },
        actions: baseMockActions,
      });

    it('offers the toggle to Creator Pro', async () => {
      mockViewerTier.mockReturnValue({ tier: 'creator_pro', isCreatorPro: true, isLoading: false });
      withRecording();
      await act(async () => {
        render(<CreatePromptForm />);
      });
      expect(screen.getByTestId('prompt-denoise-input')).toBeInTheDocument();
      expect(screen.queryByText(/is a/)).not.toBeInTheDocument();
    });

    it('shows the upsell instead of the toggle to a free account', async () => {
      withRecording();
      await act(async () => {
        render(<CreatePromptForm />);
      });
      expect(screen.queryByTestId('prompt-denoise-input')).not.toBeInTheDocument();
      expect(screen.getByText('Creator Pro')).toBeInTheDocument();
    });

    it('swaps to the upsell after a submit-time refusal, even if the tier read said pro', async () => {
      mockViewerTier.mockReturnValue({ tier: 'creator_pro', isCreatorPro: true, isLoading: false });
      withRecording({ denoiseRefused: true });
      await act(async () => {
        render(<CreatePromptForm />);
      });
      expect(screen.queryByTestId('prompt-denoise-input')).not.toBeInTheDocument();
      expect(screen.getByText('Creator Pro')).toBeInTheDocument();
    });
  });

  it('shows the record button and hides the detail form during capture (idle)', async () => {
    vi.mocked(usePromptCreation).mockReturnValue({
      state: baseMockState,
      actions: baseMockActions,
    });

    await act(async () => {
      render(<CreatePromptForm />);
    });

    // Capture stage: the record dot owns the screen, the detail form is
    // deferred until a recording exists (recording-first flow).
    expect(screen.getByTestId('create-prompt-container')).toBeDefined();
    expect(screen.getByTestId('record-audio-button')).toBeDefined();
    expect(screen.queryByTestId('prompt-title-input')).toBeNull();
    expect(screen.queryByTestId('prompt-submit-button')).toBeNull();
  });

  it('renders audio preview and form fields when audio is recorded', async () => {
    vi.mocked(usePromptCreation).mockReturnValue({
      state: {
        ...baseMockState,
        audioBlob: new Blob([''], { type: 'audio/webm' }),
        title: 'Test Title',
        description: 'Test Description',
      },
      actions: baseMockActions,
    });

    await act(async () => {
      render(<CreatePromptForm />);
    });

    expect(screen.getByTestId('prompt-title-input')).toBeDefined();
    expect(screen.getByTestId('prompt-description-input')).toBeDefined();
    expect(screen.getByTestId('prompt-submit-button')).toBeDefined();
  });

  it('renders character count for title', async () => {
    vi.mocked(usePromptCreation).mockReturnValue({
      state: {
        ...baseMockState,
        audioBlob: new Blob([''], { type: 'audio/webm' }),
        title: 'Hello',
      },
      actions: baseMockActions,
    });

    await act(async () => {
      render(<CreatePromptForm />);
    });

    expect(screen.getByText('5/80')).toBeDefined();
    expect(screen.getByTestId('prompt-title-input')).toHaveAttribute('maxLength', '80');
  });
});
