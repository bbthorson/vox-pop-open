import { useCallback, useEffect, useRef } from 'react';

/**
 * Cloudflare Turnstile, the bot check in front of "text me a code".
 *
 * Off until `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is set at build time: with no key
 * nothing loads and `getToken` answers `undefined`. The BFF asks for a token
 * only once `TURNSTILE_SECRET_KEY` is bound, so the site key must be live
 * BEFORE the secret (`specs/auth-architecture.md`, "Turning Turnstile on").
 */
const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
/** Long enough for a slow phone; short enough that a blocked script is not a hang. */
const SCRIPT_TIMEOUT_MS = 10_000;

interface TurnstileApi {
    render(container: HTMLElement, options: Record<string, unknown>): string | null | undefined;
    execute(widgetId: string): void;
    reset(widgetId: string): void;
    remove(widgetId: string): void;
}

declare global {
    interface Window {
        turnstile?: TurnstileApi;
    }
}

let loading: Promise<TurnstileApi | null> | null = null;

/** Load the script once per page. A failed load is forgotten, so the next try starts over. */
function loadTurnstile(): Promise<TurnstileApi | null> {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    loading ??= new Promise<TurnstileApi | null>((resolve) => {
        const script = document.createElement('script');
        const finish = (api: TurnstileApi | null) => {
            clearTimeout(timer);
            if (!api) {
                loading = null;
                script.remove();
            }
            resolve(api);
        };
        const timer = setTimeout(() => finish(null), SCRIPT_TIMEOUT_MS);
        script.src = SCRIPT_URL;
        script.async = true;
        script.onload = () => finish(window.turnstile ?? null);
        script.onerror = () => finish(null);
        document.head.appendChild(script);
    });
    return loading;
}

/**
 * `containerRef` goes on an element that stays mounted for as long as a code
 * can be requested, resends included. It is empty unless Cloudflare decides
 * this visitor has to click something.
 *
 * `getToken` runs one check and answers its token. A token works once, so call
 * it for every send. It answers `undefined` when there is no token to give
 * (switched off, blocked, failed) and never rejects: the BFF decides whether a
 * missing token matters, and its refusal already has copy.
 */
export function useTurnstile() {
    const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    const containerRef = useRef<HTMLDivElement>(null);
    const widgetId = useRef<string | null>(null);
    const settle = useRef<((token: string | undefined) => void) | null>(null);

    useEffect(
        () => () => {
            settle.current?.(undefined);
            if (widgetId.current) window.turnstile?.remove(widgetId.current);
            widgetId.current = null;
        },
        [],
    );

    const getToken = useCallback(async (): Promise<string | undefined> => {
        if (!siteKey) return undefined;
        const api = await loadTurnstile();
        const container = containerRef.current;
        if (!api || !container) return undefined;

        return new Promise<string | undefined>((resolve) => {
            settle.current?.(undefined);
            settle.current = resolve;
            const done = (token?: string) => {
                settle.current?.(token);
                settle.current = null;
            };
            try {
                if (widgetId.current) {
                    api.reset(widgetId.current);
                } else {
                    widgetId.current =
                        api.render(container, {
                            sitekey: siteKey,
                            // The BFF refuses a token with any other action.
                            action: 'phone-code',
                            // Run when a code is requested, not when the sheet
                            // opens: a token expires after five minutes.
                            execution: 'execute',
                            appearance: 'interaction-only',
                            retry: 'never',
                            callback: (token: string) => done(token),
                            'error-callback': () => {
                                done();
                                return true; // handled; keeps Turnstile from throwing
                            },
                            'timeout-callback': () => done(),
                            'unsupported-callback': () => done(),
                        }) ?? null;
                }
                if (widgetId.current) api.execute(widgetId.current);
                else done();
            } catch {
                done();
            }
        });
    }, [siteKey]);

    return { enabled: Boolean(siteKey), containerRef, getToken };
}
