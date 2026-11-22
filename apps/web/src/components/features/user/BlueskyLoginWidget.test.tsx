import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import BlueskyLoginWidget from './BlueskyLoginWidget';
import { getRecentAccounts } from '@/lib/atproto/recent-accounts';

/**
 * The sign-in screen's behaviour lives in `@bbthorson/atproto-cf-auth`'s
 * controller, which has its own tests. These pin the wiring: that the widget
 * hands the controller's normalised handle to the AuthPort, draws remembered
 * accounts and suggestions, and shows the callback's `?error=` copy.
 */

const signIn = vi.fn();
let searchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useSearchParams: () => searchParams,
}));

vi.mock('@vox-pop/web-auth/components/auth/auth-adapter-scope', () => ({
  useAuthState: () => ({ status: 'signed-out' }),
  useAuthAdapter: () => ({ signIn, signOut: vi.fn() }),
}));

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({ getData: vi.fn() }),
}));

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

async function renderWidget() {
  await act(async () => {
    render(<BlueskyLoginWidget />);
  });
  return screen.getByRole('combobox', { name: 'Your Bluesky or ATmosphere handle' });
}

describe('BlueskyLoginWidget', () => {
  beforeEach(async () => {
    searchParams = new URLSearchParams();
    // No real calls to Bluesky's AppView from a test: profile lookups and
    // searches find nothing unless a test says otherwise.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 404 }));
    localStorage.clear();
    await getRecentAccounts().clear();
  });

  it('normalises the handle and hands it to the AT Proto redirect', async () => {
    signIn.mockResolvedValue({ ok: false, error: { code: 'rate-limited' } });
    const input = await renderWidget();
    fireEvent.change(input, { target: { value: ' @Alice ' } });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith({ method: 'did-oauth', handle: 'alice.bsky.social' }));
    // The AuthPort's own copy, not a generic "try again".
    expect(await screen.findByRole('alert')).not.toHaveTextContent(/^$/);
  });

  it('refuses something that is not a handle without calling the server', async () => {
    const input = await renderWidget();
    fireEvent.change(input, { target: { value: 'not a handle' } });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent("That doesn't look like a handle");
    expect(signIn).not.toHaveBeenCalled();
  });

  it('offers a remembered account as a one-tap card', async () => {
    await getRecentAccounts().remember({
      did: 'did:plc:alice',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatar: 'https://cdn.bsky.app/a.jpg',
    });
    signIn.mockReturnValue(new Promise(() => {})); // the browser is leaving
    await renderWidget();

    fireEvent.click(await screen.findByRole('button', { name: 'Continue as Alice (@alice.bsky.social)' }));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith({ method: 'did-oauth', handle: 'alice.bsky.social' }));
  });

  it('forgets a remembered account from its card', async () => {
    await getRecentAccounts().remember({ did: 'did:plc:alice', handle: 'alice.bsky.social', displayName: 'Alice' });
    await renderWidget();
    fireEvent.click(await screen.findByRole('button', { name: 'Forget @alice.bsky.social on this device' }));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Recent accounts' })).toBeNull());
    expect(signIn).not.toHaveBeenCalled();
  });

  it('suggests accounts as you type', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ actors: [{ did: 'did:plc:alice', handle: 'alice.bsky.social', displayName: 'Alice' }] }),
    );
    const input = await renderWidget();
    fireEvent.change(input, { target: { value: 'ali' } });
    expect(await screen.findByRole('option', { name: /alice\.bsky\.social/ })).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-expanded', 'true');
  });

  it("shows the callback's error copy", async () => {
    searchParams = new URLSearchParams('error=atproto_account_disabled');
    await renderWidget();
    expect(await screen.findByRole('alert')).toHaveTextContent('This account has been disabled');
  });
});
