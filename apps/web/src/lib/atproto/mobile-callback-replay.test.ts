// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeBff } from '@/test/atproto-flow';

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/config/app', () => ({
    APP_CONFIG: { BASE_URL: 'https://voxpop.app', PUBLIC_BASE_URL: 'https://voxpop.audio', NAME: 'Vox Pop' },
}));
vi.mock('@vox-pop/bff-client/logger', () => ({
    default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { withCallbackReplay } from './mobile-callback-replay';

beforeEach(() => {
    vi.stubEnv('VOXPOP_API_BASE_URL', 'http://bff.test');
    vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', 'test-system-token');
});

const FAST = { waitMs: 50, pollMs: 5 };
const codeLink = (code: string) =>
    new Response(null, { status: 302, headers: { Location: `voxpop://auth/callback?code=${code}` } });

function errorOf(res: Response): string | null {
    return new URL(res.headers.get('location') ?? '').searchParams.get('error');
}

describe('withCallbackReplay', () => {
    it('runs the first request and replays its deep link for a repeat', async () => {
        fakeBff();
        const complete = vi.fn(async () => codeLink('one'));

        await withCallbackReplay('st', complete, FAST);
        const again = await withCallbackReplay('st', complete, FAST);

        expect(complete).toHaveBeenCalledTimes(1);
        expect(again.headers.get('location')).toBe('voxpop://auth/callback?code=one');
    });

    it('waits for a first request still running, then replays it', async () => {
        fakeBff();
        let finish: (r: Response) => void = () => {};
        const first = withCallbackReplay('st', () => new Promise<Response>((r) => (finish = r)), FAST);
        // Let the first claim the key before the repeat looks.
        await new Promise((r) => setTimeout(r, 5));
        const repeat = withCallbackReplay('st', vi.fn(), { waitMs: 1_000, pollMs: 5 });
        finish(codeLink('late'));
        await first;
        expect((await repeat).headers.get('location')).toBe('voxpop://auth/callback?code=late');
    });

    it('answers state_reused when the first never finishes', async () => {
        fakeBff();
        void withCallbackReplay('st', () => new Promise<Response>(() => {}), FAST);
        await new Promise((r) => setTimeout(r, 5));
        expect(errorOf(await withCallbackReplay('st', vi.fn(), FAST))).toBe('state_reused');
    });

    it('keeps requests with different states apart', async () => {
        fakeBff();
        const complete = vi.fn(async () => codeLink('x'));
        await withCallbackReplay('a', complete, FAST);
        await withCallbackReplay('b', complete, FAST);
        expect(complete).toHaveBeenCalledTimes(2);
    });

    it('runs the callback once, as before, when the store is unreachable', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
        const complete = vi.fn(async () => codeLink('y'));
        const res = await withCallbackReplay('st', complete, FAST);
        expect(complete).toHaveBeenCalledTimes(1);
        expect(res.headers.get('location')).toBe('voxpop://auth/callback?code=y');
    });

    it('does not key a request without a state', async () => {
        const bff = fakeBff();
        const complete = vi.fn(async () => codeLink('z'));
        await withCallbackReplay(null, complete, FAST);
        expect(bff.calls).toHaveLength(0);
    });
});
