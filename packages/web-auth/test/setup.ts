// jest-dom and the jsdom shims (PointerEvent, ResizeObserver, matchMedia, …)
// come from vitest-config/jsdom-setup.ts, which reactPreset runs first. Only
// what this workspace needs on top of that lives here.
import 'fake-indexeddb/auto';
