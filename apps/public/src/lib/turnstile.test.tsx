import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';

/**
 * The bot check in front of "text me a code": off without a site key, one fresh
 * token per send with one, and never a hang or a throw when Cloudflare's script
 * is blocked.
 */

type Options = { callback: (token: string) => void; 'error-callback': () => boolean };

function fakeApi(run: (options: Options, call: number) => void) {
    let options: Options;
    let calls = 0;
    return {
        render: vi.fn((_el: HTMLElement, opts: Options) => {
            options = opts;
            return 'w1';
        }),
        execute: vi.fn(() => run(options, ++calls)),
        reset: vi.fn(),
        remove: vi.fn(),
    };
}

/** Mounts the hook in a component, with its container, and hands back `getToken`. */
async function mount() {
    const { useTurnstile } = await import('./turnstile');
    let hook!: ReturnType<typeof useTurnstile>;
    function Probe() {
        hook = useTurnstile();
        return <div ref={hook.containerRef} />;
    }
    const view = render(<Probe />);
    return { getToken: () => hook.getToken(), enabled: hook.enabled, unmount: view.unmount };
}

const script = () => document.head.querySelector<HTMLScriptElement>('script[src*="turnstile"]');

beforeEach(() => {
    vi.resetModules(); // the script promise is module state
    vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', 'site-key');
});
afterEach(() => script()?.remove());

describe('useTurnstile', () => {
    it('loads nothing and gives no token without a site key', async () => {
        vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', '');
        const { getToken, enabled } = await mount();
        expect(enabled).toBe(false);
        expect(await getToken()).toBeUndefined();
        expect(script()).toBeNull();
    });

    it('loads the script on the first send, and resets the one widget for the next', async () => {
        const api = fakeApi((o, n) => o.callback(`token-${n}`));
        const { getToken, unmount } = await mount();
        expect(script()).toBeNull();

        const first = getToken();
        vi.stubGlobal('turnstile', api);
        script()!.dispatchEvent(new Event('load'));
        expect(await first).toBe('token-1');
        expect(await getToken()).toBe('token-2');

        expect(api.render).toHaveBeenCalledTimes(1);
        expect(api.reset).toHaveBeenCalledTimes(1);
        unmount();
        expect(api.remove).toHaveBeenCalledWith('w1');
    });

    it('gives no token when the check fails, and can be tried again', async () => {
        vi.stubGlobal('turnstile', fakeApi((o, n) => (n === 1 ? o['error-callback']() : o.callback('ok'))));
        const { getToken } = await mount();
        expect(await getToken()).toBeUndefined();
        expect(await getToken()).toBe('ok');
    });

    it('gives no token when the script is blocked, and loads it again next time', async () => {
        const { getToken } = await mount();
        const blocked = getToken();
        script()!.dispatchEvent(new Event('error'));
        expect(await blocked).toBeUndefined();

        void getToken();
        expect(script()).not.toBeNull();
    });

    it('gives up on a script that never answers', async () => {
        vi.useFakeTimers();
        const { getToken } = await mount();
        const pending = getToken();
        await act(() => vi.advanceTimersByTimeAsync(10_000));
        expect(await pending).toBeUndefined();
        vi.useRealTimers();
    });
});
