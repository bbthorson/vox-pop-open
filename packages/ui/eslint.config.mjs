import js from "@eslint/js";
import tseslint from "typescript-eslint";
import voxPop from "../../eslint-rules/index.mjs";

/**
 * ESLint config for `@vox-pop/ui`.
 *
 * The package is PURE PRESENTATIONAL — shadcn/Radix primitives plus the
 * cn/format/json-ld/safe-href helpers, shared by apps/web (inbox) and
 * apps/public (capture). This config enforces the invariants stated in the
 * package description at lint time rather than by convention:
 *
 *   - No Next.js imports (`next`, `next/*`). Both consumers are Next apps, so
 *     an accidental `next/link` here compiles fine locally and only breaks the
 *     day a non-Next consumer (apps/embed, Vite) picks the package up.
 *   - No Firebase imports. Auth and data belong to @vox-pop/web-auth and
 *     @vox-pop/bff-client; a primitive that reads Firebase is not presentational.
 *   - No data fetching. Components take props; callers do the fetching.
 *   - No apps/* or `@/*` path imports — ui is upstream of every app and can't
 *     reach back.
 *
 * Mirrors packages/brand-ui/eslint.config.mjs, which enforces the same
 * portability posture one layer up.
 */
export default [
    {
        ignores: ["dist/", "node_modules/"],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        languageOptions: {
            // Presentational package — browser globals only, no Node.
            globals: {
                window: "readonly",
                document: "readonly",
                navigator: "readonly",
                localStorage: "readonly",
                matchMedia: "readonly",
                HTMLElement: "readonly",
                HTMLAnchorElement: "readonly",
                HTMLButtonElement: "readonly",
                HTMLDivElement: "readonly",
                HTMLHeadingElement: "readonly",
                HTMLInputElement: "readonly",
                HTMLParagraphElement: "readonly",
                HTMLSpanElement: "readonly",
                HTMLTableElement: "readonly",
                HTMLTableCellElement: "readonly",
                HTMLTableRowElement: "readonly",
                HTMLTableSectionElement: "readonly",
                HTMLTextAreaElement: "readonly",
                HTMLUListElement: "readonly",
                HTMLLIElement: "readonly",
                SVGSVGElement: "readonly",
                MediaQueryListEvent: "readonly",
                URL: "readonly",
                console: "readonly",
                setTimeout: "readonly",
                clearTimeout: "readonly",
                setInterval: "readonly",
                clearInterval: "readonly",
                requestAnimationFrame: "readonly",
                cancelAnimationFrame: "readonly",
                ResizeObserver: "readonly",
                Event: "readonly",
                KeyboardEvent: "readonly",
                MouseEvent: "readonly",
                getComputedStyle: "readonly",
                fetch: "readonly",
            },
        },
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: [
                                "next",
                                "next/*",
                                "firebase",
                                "firebase/*",
                                "firebase-admin",
                                "firebase-admin/*",
                                "@vox-pop/bff-client",
                                "@vox-pop/bff-client/*",
                                "@vox-pop/web-auth",
                                "@vox-pop/web-auth/*",
                                "@/*",
                                "apps/*",
                                "../../apps/**",
                                "../../../apps/**",
                            ],
                            message:
                                "@vox-pop/ui is pure presentational and framework-portable. Next.js, Firebase, the data/auth layers, and apps/* paths are forbidden — components take props and the caller does the fetching. See the package description.",
                        },
                    ],
                },
            ],
            "@typescript-eslint/no-explicit-any": "warn",
            "@typescript-eslint/no-unused-vars": [
                "warn",
                {
                    argsIgnorePattern: "^_",
                    varsIgnorePattern: "^_",
                    caughtErrorsIgnorePattern: "^_",
                },
            ],
        },
    },
    // Design-token discipline (specs/design-system.md § 6). See the apps/web
    // config for the token gaps these waited on.
    //
    // Note this package is where the `--accent` trap bites hardest: the vendored
    // shadcn primitives use `focus:bg-accent` on the assumption that `--accent`
    // is a muted grey highlight. Here it's golden orange. That's a *token
    // semantics* mismatch these rules can't see — they only catch hardcoded
    // values — so it stays a review concern (audit finding D7).
    {
        files: ["src/**/*.{ts,tsx}"],
        // Tests name class strings as fixtures; exempt them.
        ignores: ["src/**/*.test.{ts,tsx}"],
        plugins: { "vox-pop": voxPop },
        rules: {
            "vox-pop/no-hardcoded-colors": "error",
            "vox-pop/no-arbitrary-font-size": "error",
        },
    },
    {
        // BRAND_COLORS is the hex expression of the tokens, for the contexts
        // that can't read CSS at all: OG images (rendered server-side by
        // satori, no cascade), the web manifest, and browser `theme-color`.
        // The module is the right shape — flagging it would be flagging the
        // solution — so the rule is off here.
        //
        // The exemption is no longer a hole: `brand.test.ts` asserts every
        // derived value against tokens.ts, which is what caught the drift this
        // rule originally surfaced (primary was a rounding step off its token;
        // bgDark still held a navy hex for a background that had become
        // espresso). The OG-only greys have no token by design — the test pins
        // that fact so the omission reads as a decision, not an oversight.
        files: ["src/config/brand.ts"],
        rules: {
            "vox-pop/no-hardcoded-colors": "off",
        },
    },
    {
        // Sanctioned exception (§ 8): StatusBadge tokenizes the
        // `text-[10px] uppercase tracking-wider` status treatment so panels
        // never reach for the raw class string. That's the whole reason the
        // primitive exists.
        files: ["src/components/ui/StatusBadge.tsx"],
        rules: {
            "vox-pop/no-arbitrary-font-size": "off",
        },
    },
    {
        // Test files run under vitest (globals: true) in a jsdom environment.
        files: ["**/*.test.ts", "**/*.test.tsx", "src/test/**"],
        languageOptions: {
            globals: {
                describe: "readonly",
                it: "readonly",
                test: "readonly",
                expect: "readonly",
                vi: "readonly",
                beforeAll: "readonly",
                afterAll: "readonly",
                beforeEach: "readonly",
                afterEach: "readonly",
            },
        },
    },
];
