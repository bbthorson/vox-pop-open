import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PublicPrompt } from './PublicPrompt';
import { ProfileView, PromptView } from 'shared/types/views';

// Minimal shape of the app-built ReplyDot auth adapter the Stream 4 tests
// exercise (the app's `submitReply` hook + the wrapped BFF client).
type ReplyAuth = {
  submitReply?: (input: {
    promptId: string;
    audioUrl: string;
    audioRef?: unknown;
    audioBlob: Blob;
  }) => Promise<void>;
};
type Uploader = {
  uploadAudio: (blob: Blob, path: string) => Promise<{ url: string; path: string; audioRef?: unknown }>;
};
// Hoisted holder so the (hoisted) embed-ui mock factory can capture into it.
const capture = vi.hoisted(() => ({
  replyAuth: undefined as ReplyAuth | undefined,
  uploader: undefined as Uploader | undefined,
}));

// Mock Next.js navigation
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}));

// Auth: post-Phase-C, EditorialPublicPrompt reads the AuthPort hooks
// (useAuthAdapter / useAuthState / useAuthenticatedApi), not legacy
// useAuth(). With no <AuthAdapterScope> wrapper here they fall back to the
// signed-out stub adapter — exactly the anonymous-visitor state these
// composition tests want, so no auth mock is needed.

// Mock Firebase client — PublicPrompt imports RecaptchaVerifier directly;
// without this mock the firebase SDK tries to initialize and throws
// "Missing App configuration value: projectId".
vi.mock('@vox-pop/web-auth/lib/firebase/client', () => ({
  RecaptchaVerifier: vi.fn(),
}));

// Auth client — spy on the BFF wrapper so the Stream 4 reply-submit tests can
// assert the payload shape. `getToken`/`postData` are benign stubs; the
// composition tests don't touch them.
const mockVoxPopPostData = vi.fn().mockResolvedValue({ postId: 'antiphony-reply-1' });
const mockVoxPopRaw = vi.fn();
const mockCoreRaw = vi.fn();
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({
    getToken: vi.fn().mockResolvedValue('tok'),
    postData: vi.fn(),
    raw: mockCoreRaw,
    voxPop: { postData: mockVoxPopPostData, raw: mockVoxPopRaw },
  }),
}));

// The upload helpers. Which one the uploader adapter calls is the load-bearing
// assertion: each backend's audio reference only means something to that
// backend (BFF → Antiphony BlobRef; core-api → storage URL), so the upload and
// the submit must agree, or the post write fails upstream.
const mockBlobRef = {
  $type: 'blob' as const,
  ref: { $link: 'bafyreireply123' },
  mimeType: 'audio/webm',
  size: 2048,
};
// Hoisted: `vi.mock`'s factory is lifted above these declarations, so it can
// only close over `vi.hoisted` values.
const uploadMocks = vi.hoisted(() => ({
  viaBff: vi.fn(),
  viaCore: vi.fn(),
}));
const mockUploadAudioViaBff = uploadMocks.viaBff;
const mockUploadAudioViaCore = uploadMocks.viaCore;
vi.mock('@vox-pop/web-api/upload-audio', () => ({
  uploadAudioViaBff: uploadMocks.viaBff,
  uploadAudioViaCore: uploadMocks.viaCore,
}));

// Mock the two-dots auth context. Shape covers the fields the editorial
// prompt page reads (mergeState, resetMerge, requestAuth, dismissAuth) so
// destructuring doesn't blow up. reCAPTCHA now lives on the auth port
// (useAuthAdapter), not this context — see Step 7 of the auth finalization.
vi.mock('./TwoDotsAuthContext', () => ({
  TwoDotsAuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useTwoDotsAuth: () => ({
    authGate: { isActive: false, handlers: null },
    requestAuth: vi.fn(),
    dismissAuth: vi.fn(),
    bottomDotAction: null,
    setBottomDotAction: vi.fn(),
    mergeState: null,
    setMergeState: vi.fn(),
    resetMerge: vi.fn(),
  }),
}));

// AuthGateSheet stays apps/web-local — out of scope for composition tests.
vi.mock('./AuthGateSheet', () => ({
  AuthGateSheet: () => null,
}));

// All the embed-ui components are mocked together via a single module
// mock (post PR 3 — they used to be separate apps/web modules with
// individual `vi.mock` calls). DotMark passes children through so the
// inner ReplyDot/ListenDot mocks are discoverable; ReplyDot captures
// the full prop set on data-* attributes so tests can assert on the
// adapter wiring (embed mode → no adapters; editorial → all three).
vi.mock('@vox-pop/embed-ui', () => ({
  DotMark: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  DotPair: ({ listen, reply, between }: {
    listen: React.ReactNode;
    reply: React.ReactNode;
    between?: React.ReactNode;
  }) => (
    <div data-testid="dot-pair">
      <div>{listen}</div>
      {between ? <div>{between}</div> : null}
      <div>{reply}</div>
    </div>
  ),
  MergedDotSuccess: () => null,
  ListenDot: ({ audioUrl }: { audioUrl: string }) => (
    <div data-testid="listen-dot" data-audio-url={audioUrl} />
  ),
  // EmbedPrompt — the shared embed composition (the `?mode=embed` branch now
  // delegates to it). Faithful enough for the composition assertions: themed
  // wrapper + title/description/handle + an anonymous reply-dot (no adapters).
  EmbedPrompt: ({
    promptId,
    title,
    description,
    handle,
    displayName,
  }: {
    promptId: string;
    title: string;
    description?: string | null;
    handle?: string;
    displayName?: string;
  }) => (
    <div className="theme-editorial">
      <div data-testid="dot-pair">
        <span>@{handle}</span>
        <span>{title}</span>
        {description ? <span>{description}</span> : null}
        <div
          data-testid="reply-dot"
          data-prompt-id={promptId}
          data-host-name={displayName || handle}
          data-is-embed="yes"
          data-has-auth="no"
          data-has-uploader="no"
          data-has-auth-gate="no"
        />
      </div>
    </div>
  ),
  ReplyDot: ({
    promptId,
    hostName,
    auth,
    uploader,
    authGate,
    isEmbed,
  }: {
    promptId: string;
    hostName?: string;
    auth?: unknown;
    uploader?: unknown;
    authGate?: unknown;
    isEmbed?: boolean;
  }) => {
    // Capture the app-built auth adapter so the Stream 4 tests can drive its
    // `submitReply` hook directly (ReplyDot itself is mocked out here).
    capture.replyAuth = auth as ReplyAuth | undefined;
    capture.uploader = uploader as Uploader | undefined;
    return (
    <div
      data-testid="reply-dot"
      data-prompt-id={promptId}
      data-host-name={hostName}
      data-has-auth={auth ? 'yes' : 'no'}
      data-has-uploader={uploader ? 'yes' : 'no'}
      data-has-auth-gate={authGate ? 'yes' : 'no'}
      data-is-embed={isEmbed ? 'yes' : 'no'}
    />
    );
  },
  // Typography components — wrap in a span so `screen.getByText` can match.
  // (Fragments are transparent; a bare text node has no parent element
  // for the text-matcher to bind to.)
  EditorialDisplay: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  EditorialLede: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  EditorialMeta: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  EditorialTitle: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  // PromptCard — only used in ?mode=card branch, not exercised by tests.
  PromptCard: () => null,
}));

const mockUser: ProfileView = {
  id: 'user-1',
  handle: 'testuser',
  displayName: 'Test User',
  bio: 'Test bio',
  avatarUrl: '',
  createdAt: new Date(),
  unreadReplyCount: 0,
  newReplierCount: 0,
};

const mockPrompt: PromptView = {
  record: {
    id: 'prompt-1',
    title: 'Test Prompt',
    description: 'Test Description',
    audioUrl: 'https://test.com/audio.mp3',
    createdAt: new Date(),
    authorId: 'user-1',
    status: 'live',
  },
  author: mockUser,
  replyCount: 0,
  likeCount: 0,
  visibility: 'public',
};

describe('PublicPrompt', () => {
  beforeEach(() => {
    mockUploadAudioViaBff.mockReset().mockResolvedValue(mockBlobRef);
    mockUploadAudioViaCore
      .mockReset()
      .mockResolvedValue('https://storage.googleapis.com/bucket/reply.webm');
    mockVoxPopPostData.mockClear();
  });

  it('renders JSON-LD structured data with correct prompt and user info', () => {
    const { container } = render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
    const script = container.querySelector('script[type="application/ld+json"]');
    expect(script).toBeDefined();
    const jsonLd = JSON.parse(script!.textContent!);
    expect(jsonLd['@context']).toBe('https://schema.org');
    expect(jsonLd['@type']).toBe('Question');
    expect(jsonLd.name).toBe('Test Prompt');
    expect(jsonLd.text).toBe('Test Description');
    expect(jsonLd.author.name).toBe('Test User');
    expect(jsonLd.author.url).toContain('/@testuser');
  });

  it('renders the prompt title and description in the editorial hero', () => {
    render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
    expect(screen.getByText('Test Prompt')).toBeDefined();
    expect(screen.getByText('Test Description')).toBeDefined();
  });

  it('renders the editorial embed composition in embed mode', () => {
    const { container } = render(
      <PublicPrompt user={mockUser} prompt={mockPrompt} mode="embed" />
    );

    // Embed wrapper carries the editorial theme class so the warm-paper
    // tokens resolve — AppLayout's embed branch does not put it on Shell.
    const themed = container.querySelector('.theme-editorial');
    expect(themed).not.toBeNull();

    // Same DotPair composition as the non-embed editorial layout — DotMark
    // + title + lede + handle meta. Title and description still render.
    expect(screen.getByTestId('dot-pair')).toBeDefined();
    expect(screen.getByText('Test Prompt')).toBeDefined();
    expect(screen.getByText('Test Description')).toBeDefined();
    expect(screen.getByText('@testuser')).toBeDefined();

    // No AuthGateSheet mount point, no "A prompt from" editorial meta —
    // those belong to the full-page flow, not the chromeless embed.
    expect(screen.queryByText(/A prompt from/)).toBeNull();
  });

  it('renders ListenDot with the audio URL routed through the proxy', () => {
    // Phase 2 of `specs/signed-url-migration.md` — public-page playback
    // goes through `/api/v1/audio?url=...` so the eventual storage.rules
    // lockdown doesn't break <audio> tags. `NEXT_PUBLIC_CORE_API_BASE_URL`
    // is undefined in this test env, so the proxy URL is relative.
    render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
    const listenDot = screen.getByTestId('listen-dot');
    const proxiedUrl = listenDot.getAttribute('data-audio-url') || '';
    expect(proxiedUrl).toContain('/api/v1/audio?url=');
    expect(proxiedUrl).toContain(encodeURIComponent('https://test.com/audio.mp3'));
  });

  it('renders text-only fallback when audioUrl is missing', () => {
    const noAudioPrompt: PromptView = {
      ...mockPrompt,
      record: { ...mockPrompt.record, audioUrl: '' },
    };
    render(<PublicPrompt user={mockUser} prompt={noAudioPrompt} />);
    expect(screen.queryByTestId('listen-dot')).toBeNull();
    expect(screen.getByText('Text-only prompt')).toBeDefined();
  });

  it('renders ReplyDot with the promptId and hostName', () => {
    render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
    const replyDot = screen.getByTestId('reply-dot');
    expect(replyDot.getAttribute('data-prompt-id')).toBe('prompt-1');
    expect(replyDot.getAttribute('data-host-name')).toBe('Test User');
  });

  it('embed mode: ReplyDot mounts WITHOUT auth/uploader/authGate (anonymous upload path)', () => {
    render(<PublicPrompt user={mockUser} prompt={mockPrompt} mode="embed" />);
    const replyDot = screen.getByTestId('reply-dot');
    expect(replyDot.getAttribute('data-is-embed')).toBe('yes');
    expect(replyDot.getAttribute('data-has-auth')).toBe('no');
    expect(replyDot.getAttribute('data-has-uploader')).toBe('no');
    expect(replyDot.getAttribute('data-has-auth-gate')).toBe('no');
  });

  it('editorial (on-domain) mode: ReplyDot receives auth + uploader + authGate adapters', () => {
    render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
    const replyDot = screen.getByTestId('reply-dot');
    expect(replyDot.getAttribute('data-is-embed')).toBe('no');
    expect(replyDot.getAttribute('data-has-auth')).toBe('yes');
    expect(replyDot.getAttribute('data-has-uploader')).toBe('yes');
    expect(replyDot.getAttribute('data-has-auth-gate')).toBe('yes');
  });

  it('uses handle as fallback when displayName is empty', () => {
    const noDisplayNameUser: ProfileView = { ...mockUser, displayName: '' };
    const prompt: PromptView = { ...mockPrompt, author: noDisplayNameUser };
    const { container } = render(<PublicPrompt user={noDisplayNameUser} prompt={prompt} />);

    // JSON-LD should fall back to handle
    const script = container.querySelector('script[type="application/ld+json"]');
    const jsonLd = JSON.parse(script!.textContent!);
    expect(jsonLd.author.name).toBe('testuser');

    // ReplyDot should receive handle as hostName fallback
    const replyDot = screen.getByTestId('reply-dot');
    expect(replyDot.getAttribute('data-host-name')).toBe('testuser');
  });

  // Stream 4 F3 — on-domain reply routing onto the BFF, gated by
  // NEXT_PUBLIC_VOXPOP_API_BASE_URL. The app owns the Antiphony payload
  // shaping (embed-ui stays protocol-agnostic), so it's asserted here.
  describe('BFF reply submit (on-domain)', () => {
    let originalVoxPopApiBaseUrl: string | undefined;

    beforeEach(() => {
      originalVoxPopApiBaseUrl = process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL;
      capture.replyAuth = undefined;
      mockVoxPopPostData.mockClear();
    });
    afterEach(() => {
      // Restore the original value rather than unconditionally deleting, so
      // this block can't leak env state onto other tests in the suite.
      if (originalVoxPopApiBaseUrl === undefined) {
        delete process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL;
      } else {
        process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL = originalVoxPopApiBaseUrl;
      }
    });

    it('does NOT wire submitReply when the BFF is unconfigured (legacy path)', () => {
      delete process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL;
      render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
      expect(capture.replyAuth?.submitReply).toBeUndefined();
    });

    it('uploads via the BFF (returning a blob ref) when configured', async () => {
      process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL = 'https://vox-pop-api.example.com';
      render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);

      const blob = new Blob(['x'], { type: 'audio/webm' });
      const result = await capture.uploader!.uploadAudio(blob, '');

      // The uploader must agree with submitReply's backend: it hands back the
      // Antiphony blob ref, which ReplyDot shuttles into the embed.
      expect(mockUploadAudioViaBff).toHaveBeenCalledWith(blob, mockVoxPopRaw, 'reply.webm');
      expect(mockUploadAudioViaCore).not.toHaveBeenCalled();
      expect(result.audioRef).toEqual(mockBlobRef);
    });

    it('falls back to the core-api upload (a url, no ref) when the BFF is unconfigured', async () => {
      delete process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL;
      render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);

      const blob = new Blob(['x'], { type: 'audio/webm' });
      const result = await capture.uploader!.uploadAudio(blob, '');

      expect(mockUploadAudioViaCore).toHaveBeenCalledWith(blob, mockCoreRaw, 'reply.webm');
      expect(mockUploadAudioViaBff).not.toHaveBeenCalled();
      expect(result.audioRef).toBeUndefined();
      expect(result.url).toBe('https://storage.googleapis.com/bucket/reply.webm');
    });

    it('wires submitReply → BFF POST /replies with the Antiphony reply shape when configured', async () => {
      process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL = 'https://vox-pop-api.example.com';
      render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);

      const submitReply = capture.replyAuth?.submitReply;
      expect(submitReply).toBeDefined();

      const audioBlob = new Blob(['x'], { type: 'audio/webm;codecs=opus' });
      // `audioRef` is what the uploader returned — the BlobRef Antiphony minted
      // for the stored bytes. embed-ui shuttles it here untouched (F7 D).
      const audioRef = {
        $type: 'blob' as const,
        ref: { $link: 'bafyreireply123' },
        mimeType: 'audio/webm',
        size: 2048,
      };
      await submitReply!({
        // `promptId` ReplyDot passes IS the parent post id (Antiphony post id
        // under the BFF read path).
        promptId: 'prompt-1',
        audioUrl: '',
        audioRef,
        audioBlob,
      });

      expect(mockVoxPopPostData).toHaveBeenCalledOnce();
      const [path, body] = mockVoxPopPostData.mock.calls[0];
      expect(path).toBe('/replies');
      // The blob ref rides through verbatim — a URL string here is what
      // Antiphony rejected (`Expected object, received string`).
      expect(body).toMatchObject({
        parentPostId: 'prompt-1',
        text: '',
        embed: {
          $type: 'dev.antiphony.embed.audio',
          audio: audioRef,
        },
      });
      // A reply carries no title (record invariant) and no legacy fields.
      expect(body).not.toHaveProperty('title');
      expect(body).not.toHaveProperty('audioUrl');
      expect(body).not.toHaveProperty('promptId');
    });
  });
});
