import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

/**
 * The jsdom shims every React workspace needs, installed by `reactPreset`
 * ahead of each workspace's own `setupFiles`.
 *
 * Before this file, apps/web, apps/public, packages/ui and packages/web-auth
 * each carried a ~50-line copy of these stubs (and brand-ui a partial one),
 * and the copies had already drifted — `props` was optional in two and
 * required in two. A workspace's own setup file now holds only what is
 * genuinely local: fake-indexeddb, media playback, canvas.
 *
 * Every stub here fills a hole jsdom leaves, so none of them changes behaviour
 * a real browser would have; they only stop components from throwing on
 * missing APIs.
 */

/**
 * Unmount whatever the last test rendered.
 *
 * Testing Library registers this itself — but only when it finds a global
 * `afterEach`, and the presets run with `globals: false`. Without this line
 * every render would stay mounted into the next test's `document.body`.
 */
afterEach(() => {
    cleanup();
});

/** Radix UI primitives dispatch and read PointerEvents; jsdom has none. */
class MockPointerEvent extends Event {
    button: number;
    ctrlKey: boolean;
    pointerType: string;

    constructor(type: string, props: PointerEventInit = {}) {
        super(type, props);
        this.button = props.button || 0;
        this.ctrlKey = props.ctrlKey || false;
        this.pointerType = props.pointerType || 'mouse';
    }
}

// Pure-Node test files in reactPreset workspaces opt into
// `// @vitest-environment node` (apps/web's API routes, etc.), and setup
// files still run there — with no `window`.
if (typeof window !== 'undefined') {
    window.PointerEvent = MockPointerEvent as unknown as typeof PointerEvent;
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    // A tab's reset-to-list scrolls its list pane to the top.
    window.HTMLElement.prototype.scrollTo = vi.fn();
    window.HTMLElement.prototype.hasPointerCapture = vi.fn();
    window.HTMLElement.prototype.releasePointerCapture = vi.fn();

    // Class-based, not `vi.fn()`: callers `new` it, and a plain function mock
    // fails with "is not a constructor".
    window.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
    };

    window.requestAnimationFrame = vi.fn((cb) => setTimeout(cb, 0) as unknown as number);
    window.cancelAnimationFrame = vi.fn((id) => clearTimeout(id));

    // Default to "doesn't match" so useMediaQuery-driven components (WorkspaceLayout
    // et al.) take the mobile breakpoint path; a test that needs desktop layout
    // overrides it per-test.
    if (!window.matchMedia) {
        window.matchMedia = vi.fn().mockImplementation((query: string) => ({
            matches: false,
            media: query,
            onchange: null,
            addListener: vi.fn(),
            removeListener: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            dispatchEvent: vi.fn(),
        }));
    }

    // Node 25+ defines a `localStorage` getter on `globalThis` that returns
    // `undefined` unless `--localstorage-file` is passed, which shadows jsdom's
    // Web Storage under Vitest 4. Install an in-memory `Storage` when absent.
    const createMemoryStorage = (): Storage => {
        const store = new Map<string, string>();
        return {
            get length() {
                return store.size;
            },
            clear() {
                store.clear();
            },
            getItem(key: string) {
                return store.has(key) ? (store.get(key) ?? null) : null;
            },
            key(index: number) {
                return [...store.keys()][index] ?? null;
            },
            removeItem(key: string) {
                store.delete(key);
            },
            setItem(key: string, value: string) {
                store.set(key, String(value));
            },
        };
    };

    for (const prop of ['localStorage', 'sessionStorage'] as const) {
        if (typeof window[prop]?.getItem !== 'function') {
            const storage = createMemoryStorage();
            Object.defineProperty(window, prop, {
                value: storage,
                configurable: true,
                writable: true,
            });
            Object.defineProperty(globalThis, prop, {
                value: storage,
                configurable: true,
                writable: true,
            });
        }
    }

    // jsdom 25's Blob lacks `.arrayBuffer()`, which Node 26's Response.blob()
    // surfaces when it constructs via jsdom's global Blob.
    if (typeof window.Blob !== 'undefined' && typeof window.Blob.prototype.arrayBuffer !== 'function') {
        window.Blob.prototype.arrayBuffer = function arrayBuffer(): Promise<ArrayBuffer> {
            return new Promise<ArrayBuffer>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result as ArrayBuffer);
                reader.onerror = () => reject(reader.error ?? new Error('Failed to read Blob'));
                reader.readAsArrayBuffer(this);
            });
        };
    }
}
