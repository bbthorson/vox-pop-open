import { FlatCompat } from "@eslint/eslintrc";
import js from "@eslint/js";
import tseslint from "typescript-eslint";

const compat = new FlatCompat({
    baseDirectory: import.meta.dirname,
    recommendedConfig: js.configs.recommended,
    allConfig: js.configs.all,
});

const config = [
    {
        ignores: ["dist/", "functions/", "**/functions/**", ".next/", "node_modules/", "coverage/", ".firebase/", "next-env.d.ts", "e2e/", "scripts/", "playwright-report/", "test-results/"],
    },
    ...compat.extends("next/core-web-vitals"),
    ...tseslint.configs.recommended,
    {
        rules: {
            "@typescript-eslint/no-explicit-any": "warn",
            "@typescript-eslint/no-unused-vars": ["warn", {
                "argsIgnorePattern": "^_",
                "varsIgnorePattern": "^_",
                "caughtErrorsIgnorePattern": "^_"
            }],
            "@typescript-eslint/no-unsafe-function-type": "warn",
            "@typescript-eslint/no-empty-object-type": "warn"
        }
    },
    // Decoupling boundary: Server Components must not import from `services/*` directly.
    // All data access goes through `serverProxy`. See specs/decoupling-migration.md.
    {
        files: [
            "src/app/**/page.tsx",
            "src/app/**/layout.tsx",
            "src/app/**/opengraph-image.tsx",
            "src/app/**/twitter-image.tsx",
            "src/app/**/icon.tsx",
            "src/app/**/apple-icon.tsx",
            "src/app/**/not-found.tsx",
        ],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["@/services/*", "@/services"],
                        message: "Server Components must use `serverProxy` from '@/lib/api/server-proxy' instead of importing from '@/services/*'. See specs/decoupling-migration.md."
                    },
                    {
                        group: ["firebase-admin", "firebase-admin/*", "@/lib/firebase/admin"],
                        message: "Server Components must not import `firebase-admin` or the admin wrapper directly. Use `verifySessionCookie` from '@/lib/auth/session-verifier' for sessions; any other admin need should be exposed through a portable interface. See specs/decoupling-migration.md."
                    }
                ]
            }]
        }
    },
    // PR-F3b stage 5: firebase-admin is gone from production code paths.
    // It's a devDependency now and only legitimately imported by the
    // dev/test routes below (via dynamic import — they're tree-shaken
    // out of the prod build by the NODE_ENV early-return guard). New
    // production code MUST NOT pull firebase-admin back in; route any
    // admin-SDK need through a system-auth endpoint on core-api.
    {
        files: ["src/**/*.ts", "src/**/*.tsx"],
        ignores: [
            // The firebase-admin wrapper module itself.
            "src/lib/firebase/admin.ts",
            // Dev/test-only routes — dynamic-import firebase-admin behind
            // a NODE_ENV guard. Verified production bundle excludes them.
            "src/app/api/auth/dev-login/route.ts",
            "src/app/api/auth/e2e-login/route.ts",
            "src/app/api/seed/route.ts",
            // Tests can stub firebase-admin via vi.mock(...).
            "src/**/*.test.ts",
            "src/**/*.test.tsx",
        ],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["firebase-admin", "firebase-admin/*", "@/lib/firebase/admin"],
                        message: "firebase-admin is gone from apps/web's production code (PR-F3b). Use sessionVerifier (lib/auth/session-verifier) or a core-api system-auth endpoint instead. See specs/decoupling-migration.md § Phase 4+ Stage 5."
                    }
                ]
            }]
        }
    },
    // Plan D pre-staging — route-group boundary isolation.
    // The web products live as Next route groups today:
    // (marketing) / (public) / (auth) / (dashboard) / (focus). To keep them
    // lift-out-able (decompose-in-monorepo-first; see specs/plan-d-repo-split.md
    // and specs/architecture.md § "Client Surfaces & AT Protocol Posture"),
    // no group may reach into another group's internals. Shared code lives in
    // @/components, @/lib, @/contexts, etc. — never in a sibling group.
    // No cross-group imports exist today; this rule keeps it that way.
    // (P3, 2026-06-18) (auth) — login / dev-login / complete-atproto-login —
    // was split out of (public) so the public viewer stays a pure, auth-free,
    // open-sourceable SSR unit; a viewer-purity ban is on the (public) block.
    // Route-group dir names contain literal parens, e.g. `(marketing)`. A bare
    // `(` is only an extglob in minimatch when preceded by `?*+@!`, so these
    // already match literally — but we escape them (`\\(`/`\\)`) to make the
    // literal-paren intent explicit and spec-correct.
    {
        files: ["src/app/\\(marketing\\)/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["**/\\(public\\)/**", "**/\\(auth\\)/**", "**/\\(dashboard\\)/**", "**/\\(focus\\)/**"],
                        message: "(marketing) must not import another route group's internals. Shared code belongs in @/components, @/lib, @/content. See specs/plan-d-repo-split.md."
                    },
                    {
                        // Marketing is the cheapest, statically-deployable lift-out
                        // (coopt the existing static site). Keep it auth/API-free.
                        group: ["@/lib/api/*", "@/lib/auth/*", "@/contexts/*", "@/contexts", "firebase", "firebase/*", "firebase-admin", "firebase-admin/*"],
                        message: "(marketing) is statically deployable and must stay auth/API-free (no firebase, no @/lib/api, no @/lib/auth, no @/contexts). See specs/architecture.md § Four web products."
                    }
                ]
            }]
        }
    },
    {
        files: ["src/app/\\(public\\)/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["**/\\(marketing\\)/**", "**/\\(auth\\)/**", "**/\\(dashboard\\)/**", "**/\\(focus\\)/**"],
                        message: "(public) must not import another route group's internals. Shared code belongs in @/components, @/lib, @/contexts. See specs/plan-d-repo-split.md."
                    },
                    {
                        // Viewer-purity (P3): (public) is the read-only, auth-free
                        // SSR viewer (handle/prompt pages, RSS) — the most
                        // open-sourceable unit. Auth moved out to (auth). Keep it
                        // firebase/auth-free so it stays liftable on its own.
                        group: ["firebase", "firebase/*", "@/lib/auth", "@/lib/auth/*", "@/lib/firebase", "@/lib/firebase/*", "@/components/auth", "@/components/auth/*"],
                        message: "(public) is the auth-free public viewer and must not import firebase, @/lib/auth, @/lib/firebase, or @/components/auth (those belong in the (auth) group). See specs/plan-d-repo-split.md § Pre-staging (P3)."
                    }
                ]
            }]
        }
    },
    {
        files: ["src/app/\\(auth\\)/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["**/\\(marketing\\)/**", "**/\\(public\\)/**", "**/\\(dashboard\\)/**", "**/\\(focus\\)/**"],
                        message: "(auth) must not import another route group's internals. Shared code belongs in @/components, @/lib, @/contexts. See specs/plan-d-repo-split.md."
                    }
                ]
            }]
        }
    },
    {
        files: ["src/app/\\(dashboard\\)/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["**/\\(marketing\\)/**", "**/\\(public\\)/**", "**/\\(auth\\)/**", "**/\\(focus\\)/**"],
                        message: "(dashboard) must not import another route group's internals. Shared code belongs in @/components, @/lib, @/contexts. See specs/plan-d-repo-split.md."
                    }
                ]
            }]
        }
    },
    {
        files: ["src/app/\\(focus\\)/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["**/\\(marketing\\)/**", "**/\\(public\\)/**", "**/\\(auth\\)/**", "**/\\(dashboard\\)/**"],
                        message: "(focus) must not import another route group's internals. Shared code belongs in @/components, @/lib, @/contexts. See specs/plan-d-repo-split.md."
                    }
                ]
            }]
        }
    }
];

export default config;
