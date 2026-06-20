import '@testing-library/jest-dom';
import { vi } from 'vitest';
import 'fake-indexeddb/auto';

// Mock PointerEvent for Radix UI
// JSDOM doesn't support PointerEvent
class MockPointerEvent extends Event {
    button: number;
    ctrlKey: boolean;
    pointerType: string;

    constructor(type: string, props: PointerEventInit) {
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
}
if (typeof window !== 'undefined') {
    window.HTMLElement.prototype.releasePointerCapture = vi.fn();

    // Mock ResizeObserver
    // Using a class based mock to satisfy "is not a constructor" error
    window.ResizeObserver = class ResizeObserver {
        observe() { }
        unobserve() { }
        disconnect() { }
    };

    // Mock requestAnimationFrame
    window.requestAnimationFrame = vi.fn((cb) => setTimeout(cb, 0) as unknown as number);
    window.cancelAnimationFrame = vi.fn((id) => clearTimeout(id));

    // Mock matchMedia for components that use useMediaQuery (WorkspaceLayout
    // et al.). Default to "doesn't match" so tests see the mobile breakpoint
    // path by default; tests that need desktop layout can override per-test.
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
