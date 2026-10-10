// eslint-config-next 16 ships flat config only, so it is imported directly
// rather than through `FlatCompat`, which this file used under Next 15.
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import { baseConfig } from "../../eslint-config/base.mjs";
import voxPop from "../../eslint-rules/index.mjs";

const config = [
    {
        // `public/sw.js` is a GENERATED, gitignored build artifact (written from
        // `src/sw-template.js` by `generate-sw.js`). Linting it reported every
        // template warning twice — once on the source you can fix, once on the
        // artifact you can't — so the real file is the template.
        // `.open-next/` is the Cloudflare Worker build output (`npm run build:cf`)
        // — generated bundles and minified static chunks, sibling to `.next/`.
        // Without it here, any lint run after a Worker build drowns in errors
        // from vendored code, since eslint's ignores are independent of
        // .gitignore.
        ignores: ["dist/", "functions/", "**/functions/**", ".next/", ".open-next/", "node_modules/", "coverage/", ".firebase/", "next-env.d.ts", "e2e/", "scripts/", "playwright-report/", "test-results/", "public/sw.js"],
    },
    ...nextCoreWebVitals,
    {
        // eslint-config-next 16 brings eslint-plugin-react-hooks 7, whose
        // React Compiler rules flag 14 existing patterns (a ref written during
        // render, setState in an effect, …). None of them is new code, and the
        // Next upgrade is meant to change nothing else, so they report as
        // warnings rather than failing lint. Fixing them and raising these back
        // to errors is its own change: docs/tech-debt.md § Next 15 → 16.
        rules: {
            "react-hooks/refs": "warn",
            "react-hooks/set-state-in-effect": "warn",
            "react-hooks/immutability": "warn",
            "react-hooks/preserve-manual-memoization": "warn",
            "react-hooks/incompatible-library": "warn",
        },
    },
    ...baseConfig,
    {
        // `src/sw-template.js` is the SOURCE of the generated `public/sw.js`
        // service worker (the generated file is ignored above). It runs in a
        // ServiceWorkerGlobalScope, not a window: `importScripts` is a worker
        // global, and `firebase` is the compat SDK that those importScripts
        // calls install. Scoped here rather than repo-wide because this is the
        // only worker source in apps/web.
        files: ["src/sw-template.js"],
        languageOptions: {
            globals: {
                importScripts: "readonly",
                firebase: "readonly",
                self: "readonly",
                clients: "readonly",
            },
        },
    },
    {
        rules: {
            "@typescript-eslint/no-unsafe-function-type": "warn",
            "@typescript-eslint/no-empty-object-type": "warn"
        }
    },
    // Design-token discipline (specs/design-system.md § 6). Colors come from
    // packages/design-tokens; type comes from the standard Tailwind scale.
    //
    // These shipped at `warn` for exactly one commit, while the two token gaps
    // behind the backlog got filled: `--overlay`/`--overlay-foreground` for the
    // modal and sheet scrims that had been reaching for `bg-black/40`, and a
    // `text-2xs` step for the fine print that had been split between
    // `text-[10px]` and `text-[11px]`. Both exist now and the backlog is at
    // zero, so they're errors — a new violation is a build failure, not a line
    // of scrollback.
    {
        files: ["src/**/*.{ts,tsx}"],
        // Tests legitimately name class strings as fixtures (asserting a
        // tailwind-merge collapse, or that a component rendered a given class).
        ignores: ["src/**/*.test.{ts,tsx}"],
        plugins: { "vox-pop": voxPop },
        rules: {
            "vox-pop/no-hardcoded-colors": "error",
            "vox-pop/no-arbitrary-font-size": "error",
        },
    },
    {
        // Sanctioned exception (§ 7): PanelHeader's Arvo small-caps title is
        // `text-[0.8125rem]`/`tracking-[0.08em]`, tokenized in the primitive so
        // no caller ever restates it. The spec names this as the one allowed
        // arbitrary type size in the workspace register.
        files: ["src/components/layout/PanelHeader.tsx"],
        rules: {
            "vox-pop/no-arbitrary-font-size": "off",
        },
    },
    // Response-envelope contract on apps/web's surviving same-origin routes
    // (auth + AT Protocol OAuth). Both rules together enforce the same
    // `{ success, data }` / `{ success: false, error }` shape core-api uses, so
    // `api.postData()` / `unwrapEnvelope()` work uniformly across origins.
    // Routes build responses via `jsonData` / `jsonError`
    // (`@vox-pop/bff-client/route-envelope`); a deliberately raw body assigns to a
    // variable first (the rule only inspects inline literals). See
    // Architecture Drift #4, archived to
    // docs/archive/tech-debt-resolved-2026H1.md.
    {
        files: ["src/app/api/**/route.{ts,tsx}"],
        plugins: { "vox-pop": voxPop },
        rules: {
            "vox-pop/require-success-envelope": "error",
            "vox-pop/no-success-envelope-extras": "error",
        },
    },
    // Allowlist: dev/test-only routes are hard-gated to 404 in production
    // (NODE_ENV check before any work) and are NOT part of the product API
    // contract, so they keep their ad-hoc shapes. Their callers are dev/e2e
    // harness code, not product clients. (`api/seed` was the third of these
    // until Drift #8 deleted it — see docs/tech-debt.md.)
    {
        files: [
            "src/app/api/auth/dev-login/route.ts",
            "src/app/api/auth/e2e-login/route.ts",
        ],
        rules: {
            "vox-pop/require-success-envelope": "off",
            "vox-pop/no-success-envelope-extras": "off",
        },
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
    // firebase-admin is unreachable from `apps/web/src` — no exemptions.
    //
    // PR-F3b stage 5 got it out of the *production* paths and moved it to a
    // devDependency, but left four holes: the `lib/firebase/admin.ts` wrapper
    // and the three dev/test routes that dynamic-imported it behind a NODE_ENV
    // guard. Drift #8 closed all four (2026-08-15) — the wrapper and `api/seed`
    // are deleted, and `dev-login` / `e2e-login` provision through the BFF's
    // `/api/v1/system/dev/users` like every other write in this tier.
    //
    // So the rule is now a boundary rather than a policy: nothing under `src/`
    // may import the Admin SDK, which is what makes `apps/web` actually the
    // pure HTTP client CLAUDE.md says it is — and what lets it run on workerd,
    // where firebase-admin does not (Phase C of the Cloudflare migration).
    //
    // The package stays in devDependencies for ONE standalone Node script
    // outside `src/**/*.ts(x)`: `src/scripts/apply-cors.js`. Its companion,
    // `seed-dev-data.mjs`, is gone — the dev seeder moved to
    // `apps/vox-pop-api/scripts/seed-dev.ts` and writes Postgres, because the
    // BFF stopped reading Firestore entirely. Matched by extension, not by an
    // exemption listed here.
    {
        files: ["src/**/*.ts", "src/**/*.tsx"],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["firebase-admin", "firebase-admin/*", "@/lib/firebase/admin"],
                        message: "firebase-admin is unreachable from apps/web (docs/tech-debt.md § Drift #8). Use sessionVerifier (lib/auth/session-verifier) for tokens, or add a system-auth endpoint on the BFF and call it over HTTP."
                    }
                ]
            }]
        }
    },
    // Plan D pre-staging — route-group boundary isolation.
    // The web products live as Next route groups today:
    // (public) / (auth) / (dashboard) / (focus). To keep them
    // lift-out-able (decompose-in-monorepo-first; see specs/plan-d-repo-split.md
    // and specs/architecture.md § "Client Surfaces & AT Protocol Posture"),
    // no group may reach into another group's internals. Shared code lives in
    // @/components, @/lib, @/contexts, etc. — never in a sibling group.
    // No cross-group imports exist today; this rule keeps it that way.
    // (P3, 2026-06-18) (auth) — login / dev-login / complete-atproto-login —
    // was split out of (public) so the public viewer stays a pure, auth-free,
    // open-sourceable SSR unit; a viewer-purity ban is on the (public) block.
    // (2026-06-19) Marketing was fully extracted to its own static app
    // (apps/marketing, served at the apex); apps/web no longer has a
    // (marketing) group — see docs/archive/url-migration.md.
    // Route-group dir names contain literal parens, e.g. `(public)`. A bare
    // `(` is only an extglob in minimatch when preceded by `?*+@!`, so these
    // already match literally — but we escape them (`\\(`/`\\)`) to make the
    // literal-paren intent explicit and spec-correct.
    {
        files: ["src/app/\\(public\\)/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["**/\\(auth\\)/**", "**/\\(dashboard\\)/**", "**/\\(focus\\)/**"],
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
                        group: ["**/\\(public\\)/**", "**/\\(dashboard\\)/**", "**/\\(focus\\)/**"],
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
                        group: ["**/\\(public\\)/**", "**/\\(auth\\)/**", "**/\\(focus\\)/**"],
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
                        group: ["**/\\(public\\)/**", "**/\\(auth\\)/**", "**/\\(dashboard\\)/**"],
                        message: "(focus) must not import another route group's internals. Shared code belongs in @/components, @/lib, @/contexts. See specs/plan-d-repo-split.md."
                    }
                ]
            }]
        }
    }
];

export default config;
