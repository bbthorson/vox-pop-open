import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";
import voxPop from "../../eslint-rules/index.mjs";

/**
 * ESLint config for `@vox-pop/api` (the Vox Pop BFF / composition layer).
 *
 * App-layer service (specs/archive/vox-pop-bff.md). It consumes app-layer
 * domain logic from `@vox-pop/hosted` and wire contracts from
 * `@vox-pop/shared`, and reaches Antiphony over HTTP.
 *
 * TWO LOAD-BEARING RULES:
 *
 * 1. **No `@antiphony/core`.** That package is the Antiphony *implementation* —
 *    importing it would run Antiphony's data layer in this process
 *    (replication), defeating the whole split. Call api.antiphony.dev over HTTP.
 *
 * 2. **No `firebase-admin`.** This is Phase C's stated exit
 *    (`specs/future/cloudflare-migration.md` § 4) and it is not hygiene — the
 *    package does not run on workerd, so a single import anywhere in this
 *    graph is enough to stop the Worker building. It is easy to reintroduce by
 *    accident precisely because it used to be everywhere: an old branch, a
 *    copy-pasted adapter, a `getAdminDb()` in a code sample. The whole of
 *    `adapters/outbound/firebase/` and `lib/firebase-admin.ts` are deleted, so
 *    there is nothing left to import *from* — this catches the package itself.
 *
 * `vox-pop/no-success-envelope-extras` enforces the response-envelope contract
 * — only `data` alongside `success: true` in `c.json` literals.
 */
/**
 * The bans that apply everywhere in this workspace.
 *
 * Hoisted into a constant because ESLint's flat config **replaces** a rule's
 * options rather than merging them: a later block that sets
 * `no-restricted-imports` for `src/**` drops every pattern the base block
 * declared. That is not hypothetical — writing this file that way silently
 * un-banned `firebase-admin` for the whole of `src/`, which is precisely the
 * directory the ban exists for, and `npm run lint` stayed green. So the scoped
 * block below spreads these rather than starting a new list.
 */
const GLOBAL_IMPORT_BANS = [
    {
        group: [
            "firebase-admin",
            "firebase-admin/*",
        ],
        message: "firebase-admin does not run on workerd, and this service is a Worker (specs/future/cloudflare-migration.md Phase D). App data is in Postgres via `lib/ports/bindings.ts`; blobs are in R2 via `adapters/outbound/r2/`; FCM is an authenticated fetch in `adapters/outbound/fcm/`.",
    },
    {
        group: [
            "@antiphony/core",
            "@antiphony/core/*",
            "../../packages/core/**",
        ],
        message: "The BFF must NOT import @antiphony/core — that's the Antiphony implementation. Call api.antiphony.dev over HTTP and import contracts from @vox-pop/shared. See specs/archive/vox-pop-bff.md.",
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
];

export default [
    {
        // `.wrangler/` (wrangler dev's tmp build) and `.wrangler-dist/`
        // (`build:cf`) hold generated single-file bundles — linting them is
        // meaningless and very loud.
        ignores: ["dist/", "node_modules/", ".wrangler/", ".wrangler-dist/"],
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
            "no-restricted-imports": ["error", { patterns: GLOBAL_IMPORT_BANS }],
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
    {
        // Outside the adapter layer, the only legitimate name for a store is
        // `lib/ports/bindings.ts`.
        //
        // This rule survives the migration it was written for, and it is worth
        // saying why rather than deleting it with the switch. It was added in
        // Wave 4 after eighteen route handlers, three `lib/` composers and one
        // middleware were found importing `outbound/firebase/user-profile-read.js`
        // and friends directly — which meant porting those adapters would have
        // left every one of them reading the old store while the writers moved.
        // Silently, on the identity path. That is the same bug
        // `reply-notifications.ts` shipped (PR #894): push stopped and the unread
        // badge froze, with nothing logged.
        //
        // There is no switch to get wrong any more, so the failure it prevents
        // has changed shape rather than gone away: a handler that names
        // `adapters/outbound/postgres/*` directly is a handler that has to be
        // found and edited by hand the next time a store moves — and the next
        // move is already visible (§ 5 wants the rate limiter on a Durable
        // Object, and `avatarStore` has a memory twin chosen at boot). The seam
        // is only worth having if nothing routes around it.
        files: ["src/**/*.ts"],
        ignores: [
            "src/**/*.test.ts",
            // The adapter layer itself: siblings compose freely.
            "src/adapters/outbound/**/*.ts",
            // The seam. Naming the stores is its entire job.
            "src/lib/ports/bindings.ts",
            // The TTL sweep is Postgres-only *by nature*, not by binding:
            // sweeping is garbage collection for Postgres specifically, and no
            // other backend here exposes a delete to route through.
            "src/lib/ttl-sweep.ts",
        ],
        rules: {
            "no-restricted-imports": ["error", {
                // Spread, not replaced — see the note on GLOBAL_IMPORT_BANS.
                patterns: [
                    ...GLOBAL_IMPORT_BANS,
                    {
                        group: [
                            "**/adapters/outbound/postgres/*",
                            "**/adapters/outbound/r2/*",
                            "**/adapters/outbound/memory/*",
                        ],
                        message:
                            "Import from `lib/ports/bindings.ts` instead. Naming a store directly pins this call site to one backend, which is how Wave 1 shipped a split-brain in reply-notifications.ts (PR #894) — push stopped and the unread badge froze, with nothing logged.",
                    },
                ],
            }],
        },
    },
];
