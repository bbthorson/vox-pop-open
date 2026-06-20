import '@testing-library/jest-dom';
import { vi } from 'vitest';

// JSDOM doesn't implement the bits Radix UI primitives reach for. Mirror the
// minimal shims apps/web's test setup installs so the shadcn components render
// under vitest. (No fake-indexeddb here — this package is pure presentational
// and never touches IndexedDB.)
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

if (typeof window !== 'undefined') {
    window.PointerEvent = MockPointerEvent as unknown as typeof PointerEvent;
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    window.HTMLElement.prototype.hasPointerCapture = vi.fn();
    window.HTMLElement.prototype.releasePointerCapture = vi.fn();

    // Class-based mock to satisfy "is not a constructor".
    window.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
    };

    window.requestAnimationFrame = vi.fn((cb) => setTimeout(cb, 0) as unknown as number);
    window.cancelAnimationFrame = vi.fn((id) => clearTimeout(id));

    // Default to "doesn't match" so useMediaQuery-driven components take the
    // mobile breakpoint path unless a test overrides it.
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
}
