import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";
import voxPop from "../../eslint-rules/index.mjs";

/**
 * ESLint config for `@vox-pop/api` (the Vox Pop BFF / composition layer).
 *
 * App-layer service (specs/archive/vox-pop-bff.md). Like core-api/relationships it MAY
 * use `firebase-admin` (it's a Firebase-wired deployment for the app data it
 * owns). It consumes app-layer domain logic from `@vox-pop/hosted` and wire
 * contracts from `@antiphony/shared`, and reaches Antiphony over HTTP.
 *
 * THE LOAD-BEARING RULE: it must NOT import `@antiphony/core`. That package is
 * the Antiphony *implementation* — importing it would run Antiphony's data
 * layer in this process (replication), defeating the whole split. The BFF calls
 * api.antiphony.dev over HTTP instead. It also must not import from apps/web.
 *
 * `vox-pop/no-success-envelope-extras` enforces the response-envelope contract
 * — only `data` alongside `success: true` in `c.json` literals.
 */
export default [
    {
        ignores: ["dist/", "node_modules/"],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        plugins: {
            "vox-pop": voxPop,
        },
        languageOptions: {
            globals: {
                ...globals.node,
            },
        },
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: [
                            "@antiphony/core",
                            "@antiphony/core/*",
                            "../../packages/core/**",
                        ],
                        message: "The BFF must NOT import @antiphony/core — that's the Antiphony implementation. Call api.antiphony.dev over HTTP and import contracts from @antiphony/shared. See specs/archive/vox-pop-bff.md.",
                    },
                    {
                        group: [
                            "@/*",
                            "apps/web/*",
                            "apps/mobile/*",
                            "../../apps/web/**",
                            "../../apps/mobile/**",
                        ],
                        message: "The BFF must not import from apps/web or apps/mobile. Dependency arrow: clients → BFF → {Antiphony, connectors, enrichment}.",
                    },
                ],
            }],
            "vox-pop/no-success-envelope-extras": "error",
            // Route declarations must go through `createAppRoute` so the
            // 401/429/500 their middleware can produce get documented. Scoped
            // to the REST adapters below, since nothing else declares routes.
            "vox-pop/use-create-app-route": "off",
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
    {
        // Route declarations live only here. `createAppRoute` derives the
        // 401/429/500 responses from a route's own `middleware` array — the
        // failure modes the handler↔schema type-check structurally cannot see
        // (they short-circuit before the handler). Bare `createRoute` silently
        // skips that, which is how 93 undocumented error responses accumulated
        // before the 2026-07-28 audit. `--fix` renames the call sites.
        files: ["src/adapters/inbound/rest/**/*.ts"],
        rules: {
            "vox-pop/use-create-app-route": "error",
        },
    },
];
