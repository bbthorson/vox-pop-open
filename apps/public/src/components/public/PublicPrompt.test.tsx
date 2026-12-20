import { act, render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PublicPrompt } from './PublicPrompt';
import type { ProfileView, PromptView } from 'shared/types/views';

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
// Hoisted holder so the (hoisted) brand-ui mock factory can capture into it.
const capture = vi.hoisted(() => ({
  replyAuth: undefined as ReplyAuth | undefined,
  uploader: undefined as Uploader | undefined,
  onProgress: undefined as ((p: number, playing: boolean, ms: number) => void) | undefined,
  onEnded: undefined as (() => void) | undefined,
}));

// Mock Next.js navigation
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}));

// Auth: post-Phase-C, EditorialPublicPrompt reads the AuthPort hooks
// (useAuthAdapter / useAuthState / useAuthenticatedApi), not legacy useAuth().
//
// PublicPrompt mounts its own <AuthenticatedProviders> (the HTTP OTP adapter)
// because Astro islands don't inherit context from the page — so the adapter
// is stubbed here rather than left to the real one. It reports `signed-out`,
// keeping the anonymous-visitor state these composition tests want, and the
// spy lets the regression test below assert the provider is actually mounted.
const httpOtpMocks = vi.hoisted(() => {
  // ONE frozen snapshot, handed back by reference. `useAuthState` reads this
  // through `useSyncExternalStore`, which compares snapshots with `Object.is`
  // — a fresh `{ status: 'signed-out' }` per call is a new identity every
  // render and spins into "Maximum update depth exceeded".
  const SIGNED_OUT = Object.freeze({ status: 'signed-out' as const });
  const state: { current: unknown } = { current: SIGNED_OUT };
  const adapter = {
    subscribe: (cb: (s: unknown) => void) => {
      cb(state.current);
      return () => {};
    },
    getState: () => state.current,
  };
  return { adapter, state, SIGNED_OUT, getHttpOtpAdapter: vi.fn(() => adapter) };
});
vi.mock('@vox-pop/web-auth/lib/auth/http-otp-adapter', () => ({
  getHttpOtpAdapter: httpOtpMocks.getHttpOtpAdapter,
}));

// Auth client. Since F7 H `authenticatedApi` IS the BFF client — there is no
// `.voxPop` namespace and no second backend to pick between.
const mockPostData = vi.fn().mockResolvedValue({ postId: 'antiphony-reply-1' });
const mockRaw = vi.fn();
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({
    getToken: vi.fn().mockResolvedValue('tok'),
    postData: mockPostData,
    raw: mockRaw,
  }),
}));

// The upload helper hands back the ref Antiphony minted for the stored bytes;
// ReplyDot shuttles it into `submitReply` untouched, and it rides into the embed
// verbatim. A URL string in that slot is what Antiphony rejects.
const mockBlobRef = {
  $type: 'blob' as const,
  ref: { $link: 'bafyreireply123' },
  mimeType: 'audio/webm',
  size: 2048,
};
// Hoisted: `vi.mock`'s factory is lifted above these declarations, so it can
// only close over `vi.hoisted` values.
const uploadMocks = vi.hoisted(() => ({ viaBff: vi.fn() }));
const mockUploadAudioViaBff = uploadMocks.viaBff;
vi.mock('@vox-pop/bff-client/upload-audio', () => ({
  uploadAudioViaBff: uploadMocks.viaBff,
}));

const twoDotsState = vi.hoisted(() => ({ mergeState: null as unknown }));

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
    mergeState: twoDotsState.mergeState,
    setMergeState: vi.fn(),
    resetMerge: vi.fn(),
  }),
}));

// AuthGateSheet stays apps/web-local — out of scope for composition tests.
vi.mock('./AuthGateSheet', () => ({
  AuthGateSheet: () => null,
}));

// All the brand-ui components are mocked together via a single module
// mock (post PR 3 — they used to be separate apps/web modules with
// individual `vi.mock` calls). DotMark passes children through so the
// inner ReplyDot mock is discoverable; ReplyDot captures
// the full prop set on data-* attributes so tests can assert on the
// adapter wiring (embed mode → no adapters; editorial → all three).
vi.mock('@vox-pop/brand-ui', () => ({
  // Pass-through: the real one is a LazyMotion feature provider. PublicPrompt
  // mounts it because Astro islands don't inherit ClientProviders' context —
  // without it the brand-ui `m.*` icons stay stuck at `initial` opacity 0.
  MotionProviderMax: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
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
  // AudioDot = DotMark + ListenDot. Renders the fallback when there's no
  // audio, exactly as the real one does, so the text-only assertions below
  // still exercise that branch.
  AudioDot: ({ audioUrl, fallback, onProgress, onEnded }: {
    audioUrl?: string | null;
    fallback?: React.ReactNode;
    onProgress?: (p: number, playing: boolean, ms: number) => void;
    onEnded?: () => void;
  }) => {
    capture.onProgress = onProgress;
    capture.onEnded = onEnded;
    return audioUrl ? <div data-testid="listen-dot" data-audio-url={audioUrl} /> : <>{fallback}</>;
  },
  DOT_SIZE: { panel: '', editorial: '', editorialWide: '' },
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
  heroSizeFor: () => 'hero',
  // Keeps `as` and passes props through: the caption slot renders the lede as
  // a <div> with a test id.
  EditorialLede: ({ as: As = 'span', children, ...rest }: { as?: React.ElementType; children?: React.ReactNode }) => (
    <As {...rest}>{children}</As>
  ),
  EditorialMeta: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  EditorialTitle: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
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
  // Required since #870 gave `tier` a `.default('free')`: a schema default makes
  // the field optional on the way IN and guaranteed on the way OUT, so the
  // parsed `ProfileView` this mock stands in for always carries one. `free` is
  // the right fixture value here regardless — this suite renders the public
  // capture page, which is ungated.
  tier: 'free',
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
    mockPostData.mockClear();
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

  describe('captions', () => {
    const captioned: PromptView = {
      ...mockPrompt,
      transcriptSegments: [
        { startMs: 0, endMs: 1200, text: 'Hi, it’s the show.' },
        { startMs: 1500, endMs: 3000, text: 'What should we cover next?' },
      ],
    };
    const play = (ms: number, playing = true) =>
      act(() => {
        capture.onProgress?.(0, playing, ms);
      });

    it('shows the description until the prompt plays, then the cue for the playhead', () => {
      render(<PublicPrompt user={mockUser} prompt={captioned} />);
      expect(screen.getByText('Test Description')).toBeDefined();
      expect(screen.queryByTestId('prompt-caption')).toBeNull();

      play(2000);
      expect(screen.getByTestId('prompt-caption').textContent).toBe('What should we cover next?');
      expect(screen.queryByText('Test Description')).toBeNull();
    });

    it('keeps the cue on pause and goes back to the description at the end', () => {
      render(<PublicPrompt user={mockUser} prompt={captioned} />);
      play(500);
      play(500, false);
      expect(screen.getByTestId('prompt-caption').textContent).toBe('Hi, it’s the show.');

      act(() => capture.onEnded?.());
      expect(screen.queryByTestId('prompt-caption')).toBeNull();
      expect(screen.getByText('Test Description')).toBeDefined();
    });

    it('hides the moving cue from screen readers and gives them the whole transcript once', () => {
      render(<PublicPrompt user={mockUser} prompt={captioned} />);
      play(500);
      expect(screen.getByTestId('prompt-caption').getAttribute('aria-hidden')).toBe('true');
      expect(screen.getByTestId('prompt-transcript').textContent).toBe(
        'Transcript: Hi, it’s the show. What should we cover next?',
      );
    });

    it('renders exactly the old description for a prompt with no transcript', () => {
      render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
      play(500);
      expect(screen.queryByTestId('prompt-caption-slot')).toBeNull();
      expect(screen.queryByTestId('prompt-transcript')).toBeNull();
      expect(screen.getByText('Test Description')).toBeDefined();
    });
  });

  // `specs/organizations.md` § 3: every member of an org hears its prompts'
  // replies, so the replier is told whose team before recording.
  it("says whose team hears the reply on an org prompt, and links the org", () => {
    render(
      <PublicPrompt
        user={mockUser}
        prompt={{ ...mockPrompt, organization: { id: 'org-1', name: 'Acme Radio', slug: 'acme' } }}
      />,
    );
    const line = screen.getByTestId('org-reply-line');
    expect(line).toHaveTextContent("Your reply goes to Acme Radio’s team.");
    expect(screen.getByRole('link', { name: 'Acme Radio' })).toHaveAttribute('href', '/@acme');
  });

  it('shows no team line on a personal prompt', () => {
    render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
    expect(screen.queryByTestId('org-reply-line')).not.toBeInTheDocument();
  });

  it('plays the audio URL as-is, with no proxy hop', () => {
    // Stream 4 F7 B: the read path hands back Antiphony's signed playback URL,
    // so the page plays it directly. It used to be wrapped through core-api's
    // `/api/v1/audio?url=...` proxy — that proxy (and core-api) is gone, and
    // re-wrapping a signed URL would only break it.
    render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
    const listenDot = screen.getByTestId('listen-dot');
    expect(listenDot.getAttribute('data-audio-url')).toBe('https://test.com/audio.mp3');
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

  it('mounts the HTTP OTP auth adapter inside its own island', () => {
    // Regression guard. AuthenticatedProviders was orphaned by the Astro
    // migration (#791): the Next route group whose layout.tsx wrapped it was
    // replaced by [promptId].astro, which renders <PublicPrompt client:load />
    // bare. Nothing threw — `useAuthAdapter()` just fell through to the
    // signed-out stub, whose `signIn()` returns `not-signed-in` WITHOUT
    // issuing a request, so the OTP send path was dead for months with no
    // network call to show for it.
    //
    // Wrapping the .astro page or ClientProviders would NOT fix that: each
    // `client:*` directive is its own React root, so the provider has to be
    // mounted inside this component. Asserting the factory ran is what pins
    // that down.
    render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
    expect(httpOtpMocks.getHttpOtpAdapter).toHaveBeenCalled();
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
  // shaping (brand-ui stays protocol-agnostic), so it's asserted here.
  describe('reply submit (on-domain)', () => {
    beforeEach(() => {
      capture.replyAuth = undefined;
    });

    it('uploads through the BFF, handing ReplyDot the blob ref Antiphony minted', async () => {
      render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);

      const blob = new Blob(['x'], { type: 'audio/webm' });
      const result = await capture.uploader!.uploadAudio(blob, '');

      // Naming the prompt as the parent is what stores the audio in its
      // private reply space; without it the reply's audio would be public.
      expect(mockUploadAudioViaBff).toHaveBeenCalledWith(blob, mockRaw, 'reply.webm', {
        parentPostId: mockPrompt.record.id,
      });
      expect(result.audioRef).toEqual(mockBlobRef);
      // `url`/`path` are vestigial (the legacy uploader's storage-URL contract)
      // and unused downstream.
      expect(result.url).toBe('');
    });

    it('wires submitReply → POST /replies with the Antiphony reply shape', async () => {
      render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);

      const submitReply = capture.replyAuth?.submitReply;
      expect(submitReply).toBeDefined();

      const audioBlob = new Blob(['x'], { type: 'audio/webm;codecs=opus' });
      // `audioRef` is what the uploader returned — the BlobRef Antiphony minted
      // for the stored bytes. brand-ui shuttles it here untouched (F7 D).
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

      expect(mockPostData).toHaveBeenCalledOnce();
      const [path, body] = mockPostData.mock.calls[0];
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

  describe('post-reply AT Protocol linking', () => {
    it('shows a success banner for #atproto_linked= and clears the hash', () => {
      window.history.replaceState(null, '', '/@creator/prompt-1#atproto_linked=alice.bsky.social');
      render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
      expect(screen.getByTestId('atproto-link-banner').textContent).toContain('@alice.bsky.social');
      expect(window.location.hash).toBe('');
    });

    it('shows the already-in-use error banner for #atproto_link_error=already_in_use', () => {
      window.history.replaceState(null, '', '/@creator/prompt-1#atproto_link_error=already_in_use');
      render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
      expect(screen.getByTestId('atproto-link-banner').textContent).toContain(
        'already linked to another Vox Pop account',
      );
      expect(window.location.hash).toBe('');
    });

    it('offers linking once per phone-signed-in replier and hides it after Not now', () => {
      localStorage.clear();
      const signedInPhone = Object.freeze({
        status: 'signed-in' as const,
        user: { uid: 'phone-u1', phoneNumber: '+15551234567' },
      });
      httpOtpMocks.state.current = signedInPhone;
      twoDotsState.mergeState = { phase: 'merged', isNewUser: true };

      try {
        const { unmount } = render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
        expect(screen.getByTestId('atproto-link-prompt')).toBeTruthy();

        act(() => {
          screen.getByText('Not now').click();
        });
        expect(screen.queryByTestId('atproto-link-prompt')).toBeNull();
        expect(localStorage.getItem('voxpop:atproto-link-prompted:phone-u1')).toBe('1');

        unmount();
        render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
        expect(screen.queryByTestId('atproto-link-prompt')).toBeNull();
      } finally {
        httpOtpMocks.state.current = httpOtpMocks.SIGNED_OUT;
        twoDotsState.mergeState = null;
      }
    });
  });
});
