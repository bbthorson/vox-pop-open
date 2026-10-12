// jest-dom and the jsdom shims (PointerEvent, ResizeObserver, matchMedia, …)
// come from vitest-config/jsdom-setup.ts, which reactPreset runs first. Only
// what this workspace needs on top of that lives here.
//
// The reference below is types only: it gives `tsc` the jest-dom matchers
// (`toBeInTheDocument` et al.), since the runtime import lives outside this
// workspace's tsconfig.
/// <reference types="@testing-library/jest-dom/vitest" />
import 'fake-indexeddb/auto';
