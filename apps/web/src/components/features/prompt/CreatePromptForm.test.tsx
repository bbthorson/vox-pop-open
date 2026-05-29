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

vi.mock('@/components/auth/FirebaseAuthProvider', () => ({
  useAuth: () => ({
    user: { uid: 'user-1' }
  }),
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
  publishToAtproto: false,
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
  setPublishToAtproto: vi.fn(),
};

describe('CreatePromptForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders single-page form with record button and submit', async () => {
    vi.mocked(usePromptCreation).mockReturnValue({
      state: baseMockState,
      actions: baseMockActions,
    });

    await act(async () => {
      render(<CreatePromptForm />);
    });

    expect(screen.getByTestId('create-prompt-container')).toBeDefined();
    expect(screen.getByTestId('record-audio-button')).toBeDefined();
    expect(screen.getByTestId('prompt-title-input')).toBeDefined();
    expect(screen.getByTestId('prompt-submit-button')).toBeDefined();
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

    expect(screen.getByText('5/100')).toBeDefined();
    expect(screen.getByTestId('prompt-title-input')).toHaveAttribute('maxLength', '100');
  });
});
