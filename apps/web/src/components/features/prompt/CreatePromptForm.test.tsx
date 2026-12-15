import { render, screen, act, fireEvent } from '@testing-library/react';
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

// Captures the form's `onFinal` so a test can play the end of a take.
let speechOnFinal: ((transcript: string) => void) | undefined;
vi.mock('@/hooks/use-speech-recognition', () => ({
  useSpeechRecognition: (opts: { onFinal: (t: string) => void }) => {
    speechOnFinal = opts.onFinal;
    return { supported: true, isListening: false, start: vi.fn(), stop: vi.fn() };
  },
}));

const mockGenerateTitle = vi.fn<(transcript: string) => Promise<string | null>>();
vi.mock('@/lib/ai/generate-prompt-title', () => ({
  generatePromptTitle: (t: string) => mockGenerateTitle(t),
}));

// The real recorder, with its props captured so a test can play the kit's
// side of a take (seconds ticking, the take ending) without a microphone.
type RecorderProps = {
  onRecordingStatusChange?: (recording: boolean) => void;
  onRecordingSecondsChange?: (seconds: number) => void;
  onPhaseChange?: (phase: 'idle' | 'recording' | 'review') => void;
  discardStyle?: string;
};
const recorder = vi.hoisted(() => ({ props: undefined as RecorderProps | undefined }));
vi.mock('@vox-pop/brand-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vox-pop/brand-ui')>();
  return {
    ...actual,
    RecordingContent: (props: RecorderProps & React.ComponentProps<typeof actual.RecordingContent>) => {
      recorder.props = props;
      return <actual.RecordingContent {...props} />;
    },
  };
});

const mockViewerTier = vi.fn(() => ({ tier: 'free', isCreatorPro: false, isLoading: false }));
vi.mock('@/hooks/use-viewer-tier', () => ({
  useViewerTier: () => mockViewerTier(),
}));

// The "Post as" picker's org list. Empty by default: most accounts are in no org.
const mockOrgs = vi.hoisted(() => vi.fn((): { record: { id: string; name: string } }[] => []));
vi.mock('@/hooks/use-authed-query', () => ({
  useAuthedQuery: () => ({ data: mockOrgs() }),
}));
// The picked org's settings. Unlisting is off unless a test turns it on.
const mockOrgSettings = vi.hoisted(() => vi.fn((): { allowMemberUnlisting: boolean } | undefined => undefined));
vi.mock('@/hooks/use-org-settings', () => ({
  useOrgSettings: () => ({ data: mockOrgSettings() }),
}));
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({ getData: vi.fn() }),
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
  listed: true,
  orgId: null as string | null,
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
  setListed: vi.fn(),
  setOrgId: vi.fn(),
};

describe('CreatePromptForm', () => {
  beforeEach(() => {
    mockViewerTier.mockReturnValue({ tier: 'free', isCreatorPro: false, isLoading: false });
  });

  describe('profile listing (prompts.unlisted)', () => {
    const withRecording = (state: Partial<typeof baseMockState> = {}) =>
      vi.mocked(usePromptCreation).mockReturnValue({
        state: { ...baseMockState, audioBlob: new Blob([''], { type: 'audio/webm' }), title: 'Test Title', ...state },
        actions: baseMockActions,
      });

    it('offers "Show on my profile", ticked, to every account', async () => {
      withRecording();
      await act(async () => {
        render(<CreatePromptForm />);
      });
      const box = screen.getByTestId('prompt-listed-input') as HTMLInputElement;
      expect(box.checked).toBe(true);
      expect(screen.getByText('Show on my profile')).toBeInTheDocument();
    });

    it('unticking it asks for an unlisted prompt, and says the link still works', async () => {
      withRecording({ listed: false });
      await act(async () => {
        render(<CreatePromptForm />);
      });
      expect(screen.getByText(/anyone you send the link to can open it/)).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('prompt-listed-input'));
      expect(baseMockActions.setListed).toHaveBeenCalledWith(true);
    });
  });

  describe('post as an organization', () => {
    const withRecording = (state: Partial<typeof baseMockState> = {}) =>
      vi.mocked(usePromptCreation).mockReturnValue({
        state: { ...baseMockState, audioBlob: new Blob([''], { type: 'audio/webm' }), title: 'Test Title', ...state },
        actions: baseMockActions,
      });

    it('offers no picker to an account in no organization', async () => {
      withRecording();
      await act(async () => {
        render(<CreatePromptForm />);
      });
      expect(screen.queryByTestId('prompt-post-as-input')).not.toBeInTheDocument();
    });

    it('lists the viewer\'s organizations, and picking one posts as it', async () => {
      mockOrgs.mockReturnValue([{ record: { id: 'org-1', name: 'Acme Radio' } }]);
      withRecording();
      await act(async () => {
        render(<CreatePromptForm />);
      });
      const picker = screen.getByTestId('prompt-post-as-input') as HTMLSelectElement;
      expect(screen.getByRole('option', { name: 'Acme Radio' })).toBeInTheDocument();
      fireEvent.change(picker, { target: { value: 'org-1' } });
      expect(baseMockActions.setOrgId).toHaveBeenCalledWith('org-1');
    });

    it('offers unlisting for an org prompt when the org allows it', async () => {
      mockOrgs.mockReturnValue([{ record: { id: 'org-1', name: 'Acme Radio' } }]);
      mockOrgSettings.mockReturnValue({ allowMemberUnlisting: true });
      withRecording({ orgId: 'org-1' });
      await act(async () => {
        render(<CreatePromptForm />);
      });
      expect(screen.getByTestId('prompt-listed-input')).toBeInTheDocument();
      expect(screen.getByText("Show on the organization's profile")).toBeInTheDocument();
      expect(screen.queryByTestId('prompt-org-listed-note')).not.toBeInTheDocument();
    });

    it('does not offer unlisting for an org prompt when the org does not allow it', async () => {
      mockOrgs.mockReturnValue([{ record: { id: 'org-1', name: 'Acme Radio' } }]);
      mockOrgSettings.mockReturnValue({ allowMemberUnlisting: false });
      withRecording({ orgId: 'org-1' });
      await act(async () => {
        render(<CreatePromptForm />);
      });
      expect(screen.queryByTestId('prompt-listed-input')).not.toBeInTheDocument();
      expect(screen.getByTestId('prompt-org-listed-note')).toBeInTheDocument();
    });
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

  describe('end of a take', () => {
    const LONG_TAKE = 'So I have been wondering, and I would love to hear from all of you, '.repeat(6);
    const withTitle = (title: string) =>
      vi.mocked(usePromptCreation).mockReturnValue({
        state: { ...baseMockState, audioBlob: new Blob([''], { type: 'audio/webm' }), title },
        actions: baseMockActions,
      });

    it('never writes the live transcript into the description', async () => {
      mockGenerateTitle.mockResolvedValue('What are you wondering about?');
      withTitle('');
      await act(async () => {
        render(<CreatePromptForm />);
      });
      await act(async () => {
        speechOnFinal?.(LONG_TAKE);
      });
      expect(baseMockActions.setDescription).not.toHaveBeenCalled();
      expect(baseMockActions.setTitle).toHaveBeenCalledWith('What are you wondering about?');
    });

    it('does not replace a title the creator typed', async () => {
      mockGenerateTitle.mockResolvedValue('A machine title');
      withTitle('My own question');
      await act(async () => {
        render(<CreatePromptForm />);
      });
      await act(async () => {
        speechOnFinal?.(LONG_TAKE);
      });
      expect(baseMockActions.setTitle).not.toHaveBeenCalled();
    });
  });

  it('calls the title field "Your question"', async () => {
    vi.mocked(usePromptCreation).mockReturnValue({
      state: { ...baseMockState, audioBlob: new Blob([''], { type: 'audio/webm' }), title: 'Hi there' },
      actions: baseMockActions,
    });
    await act(async () => {
      render(<CreatePromptForm />);
    });
    expect(screen.getByLabelText('Your question')).toBe(screen.getByTestId('prompt-title-input'));
  });

  describe('time left on a take', () => {
    const startTake = async () => {
      vi.mocked(usePromptCreation).mockReturnValue({ state: baseMockState, actions: baseMockActions });
      await act(async () => {
        render(<CreatePromptForm />);
      });
      act(() => {
        recorder.props?.onPhaseChange?.('recording');
        recorder.props?.onRecordingStatusChange?.(true);
      });
    };
    const tick = (seconds: number) =>
      act(() => {
        recorder.props?.onRecordingSecondsChange?.(seconds);
      });
    const endTake = () =>
      act(() => {
        recorder.props?.onRecordingStatusChange?.(false);
        recorder.props?.onRecordingSecondsChange?.(0);
        recorder.props?.onPhaseChange?.('review');
      });

    it('offers a retake, not a bare discard', async () => {
      await startTake();
      expect(recorder.props?.discardStyle).toBe('rerecord');
    });

    it('shows a clock against the limit while recording, hidden from screen readers', async () => {
      await startTake();
      tick(42);
      const clock = screen.getByTestId('prompt-recording-clock');
      expect(clock.textContent).toBe('0:42 / 1:30');
      expect(clock.getAttribute('aria-hidden')).toBe('true');
      expect(screen.getByTestId('prompt-record-caption').textContent).toBe('Speak clearly. Tap to stop.');
    });

    it('warns in the live caption for the last ten seconds', async () => {
      await startTake();
      tick(80);
      expect(screen.getByTestId('prompt-record-caption').textContent).toBe(
        'Almost out of time. Recording stops at 1:30.',
      );
    });

    it('explains a take that ran to the limit, and says nothing for one stopped early', async () => {
      await startTake();
      tick(89);
      endTake();
      expect(screen.getByTestId('prompt-limit-notice').textContent).toContain('Recording stopped at 1:30');

      act(() => {
        recorder.props?.onRecordingStatusChange?.(true);
      });
      tick(30);
      endTake();
      expect(screen.queryByTestId('prompt-limit-notice')).toBeNull();
    });
  });
});
