import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";
import voxPop from "../../eslint-rules/index.mjs";

/**
 * ESLint config for `@vox-pop/api` (the Vox Pop BFF / composition layer).
 *
 * App-layer service (specs/archive/vox-pop-bff.md). It MAY use `firebase-admin`
 * (it's a Firebase-wired deployment for the app data it owns), unlike the
 * tier-2 services, which reach data through it. It consumes app-layer domain
 * logic from `@vox-pop/hosted` and wire
 * contracts from `@vox-pop/shared`, and reaches Antiphony over HTTP.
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
    {
        // Inbound adapters translate HTTP ↔ domain; the Firebase SDK belongs in
        // `adapters/outbound/firebase/`. This was a convention until eight route
        // handlers were found violating it while the tech-debt registry asserted
        // the opposite (Architecture Drift #7, closed 2026-08-06) — hence a rule.
        //
        // `isUsingEmulator` stays allowed by default: it's an environment
        // predicate, not a database handle. Type-only imports are allowed too.
        //
        // Tests are excluded — they mock `lib/firebase-admin.js` by design, and
        // that mock is what lets a store extraction be verified without
        // rewriting the suite.
        files: ["src/adapters/inbound/**/*.ts"],
        ignores: ["src/adapters/inbound/**/*.test.ts"],
        rules: {
            "vox-pop/no-firebase-data-access": "error",
        },
    },
    {
        // `lib/` is Firebase-free by exception, not by rule — `firebase-admin.ts`
        // is the bootstrap and `session-verifier.ts` is auth infrastructure. But
        // these three had no such claim: `pending-uploads.ts` and
        // `idempotency.ts` held Firestore (and Storage) directly from `lib/`,
        // which is how `specs/future/cloudflare-migration.md` § 2 came to file
        // both as *unplanned* Phase C work — everything else was already behind
        // the Drift #7 seam and they were not. Their storage now lives behind
        // the ports in `lib/ports/`, and this keeps it there.
        //
        // `getAdminStorage` is added to the accessor list because the staged
        // audio is half of what moved; the rule's default list doesn't include
        // it (`inbound/rest/users-avatar.ts` still imports it, which is its own
        // debt, not this boundary's).
        files: [
            "src/lib/pending-uploads.ts",
            "src/lib/idempotency.ts",
            "src/lib/ports/**/*.ts",
        ],
        rules: {
            "vox-pop/no-firebase-data-access": ["error", {
                handleAccessors: ["getAdminDb", "getAdmin", "getAdminAuth", "getAdminStorage"],
                guidance:
                    "This module's storage lives behind a port in `lib/ports/` — extend the binding in `adapters/outbound/firebase/` and rebind it in `lib/ports/bindings.ts` instead. See specs/future/cloudflare-migration.md § 2.",
            }],
        },
    },
    {
        // The outbound layer's job IS Firestore, so `getAdminDb` and the SDK
        // packages are unrestricted here. The Firebase **Auth** SDK is the
        // exception: it lives in exactly one module, `user-auth.ts`, so the
        // dependency runs one way (Firestore stores → auth store, never back)
        // and an auth-adapter swap has a single blast radius — see
        // docs/tech-debt.md § Auth-SDK ownership and Open Design Question #6.
        //
        // `lib/` is intentionally out of scope: `session-verifier.ts` verifies
        // tokens as auth infrastructure, the same category as
        // `lib/firebase-admin.ts` itself.
        files: ["src/adapters/outbound/**/*.ts"],
        ignores: [
            "src/adapters/outbound/**/*.test.ts",
            "src/adapters/outbound/firebase/user-auth.ts",
        ],
        rules: {
            "vox-pop/no-firebase-data-access": ["error", {
                handleAccessors: ["getAdminAuth"],
                allowPackageImports: true,
                guidance:
                    "The Firebase Auth SDK lives in exactly one module — `adapters/outbound/firebase/user-auth.ts`. Add a function there and call it from here. See docs/tech-debt.md § Auth-SDK ownership.",
            }],
        },
    },
    {
        // `reply-notifications.ts` sits in `outbound/firebase/` but is a
        // *consumer*, not a store binding — it sends a push and updates the
        // recipient's badge, and both of those stores belong to somebody else.
        //
        // It is here because it was the migration's one live split-brain. It
        // read FCM tokens and incremented the unread badge straight out of
        // Firestore, on collections Wave 1 had already moved, so with
        // `DATABASE_URL` bound the badge never rose and push never fired — with
        // nothing logged, on the main reply path. An audit that enumerates
        // adapters cannot catch that; only a rule about who may touch the
        // database can.
        //
        // `getAdminMessaging` stays allowed. FCM is a different Google product
        // and § 10 of the migration spec deliberately keeps it. When that call
        // becomes an authenticated `fetch` to FCM HTTP v1, this file stops being
        // a Firebase adapter at all, moves out of this directory, and this
        // block goes with it.
        files: ["src/adapters/outbound/firebase/reply-notifications.ts"],
        rules: {
            "vox-pop/no-firebase-data-access": ["error", {
                handleAccessors: ["getAdminDb", "getAdmin", "getAdminAuth", "getAdminStorage"],
                allowPackageImports: true,
                guidance:
                    "This module must reach stores through `lib/ports/bindings.ts`, never Firestore directly — it is a consumer, and the collections it wants are already migrated. Add a method to both bindings and rebind it. See specs/future/cloudflare-migration.md § 6.",
            }],
        },
    },
    {
        // The other half of the same gap, added in Wave 4.
        //
        // The block above stops a consumer reaching *Firestore*. It cannot stop
        // a consumer reaching a *binding* — and that is the shape Wave 4 found:
        // eighteen route handlers, three `lib/` composers and one middleware
        // imported `outbound/firebase/user-profile-read.js` and friends
        // directly, so porting those adapters to Postgres would have left every
        // one of them reading Firebase while the writers moved. Silently, on the
        // identity path.
        //
        // That is `reply-notifications.ts`'s bug with a different spelling, and
        // an inventory of adapters does not catch either. What catches both is a
        // rule about who may name a store: outside the adapter layer, the only
        // legitimate name is `lib/ports/bindings.ts`.
        //
        // Deliberately covers `postgres/` too. A direct Postgres import is the
        // same mistake with the failure inverted — it would keep working right
        // up until someone unbinds `DATABASE_URL`.
        files: ["src/**/*.ts"],
        ignores: [
            "src/**/*.test.ts",
            // The adapter layer itself: siblings compose freely, and one half of
            // a binding pair may delegate to the other.
            "src/adapters/outbound/**/*.ts",
            // The seam. Naming both stores is its entire job.
            "src/lib/ports/bindings.ts",
            // `notifyNewReply` is a *consumer* that happens to live in
            // `outbound/firebase/` because it holds the FCM SDK — it is not a
            // store binding and has nothing to pick between. It leaves that
            // directory when FCM becomes an authenticated `fetch`
            // (`specs/future/cloudflare-migration.md` § 10), and this line goes
            // with it.
            "src/lib/reply-creation.ts",
            // The TTL sweep is Postgres-only *by nature*, not by binding.
            //
            // Three of the six tables it collects now DO have a Firebase half
            // (Phase 4 put rate_limits, pending_uploads and idempotency_keys on
            // the switch), so "there is no other implementation" — which is what
            // this exemption said until then — is no longer the reason. The
            // accurate one: sweeping is garbage collection for *Postgres
            // specifically*. Firestore collects its own rows through platform
            // TTL policies, which is why no Firebase binding exposes a delete to
            // pick between, and why `runTtlSweep` returns zeros outright when
            // `DATABASE_URL` is unset. Routing these through the switch would
            // offer a choice that has one option on one side and none on the
            // other.
            "src/lib/ttl-sweep.ts",
        ],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [{
                    group: [
                        "**/adapters/outbound/firebase/*",
                        "**/adapters/outbound/postgres/*",
                    ],
                    message:
                        "Import from `lib/ports/bindings.ts` instead. Naming a store directly pins this call site to one side of the migration switch, which is how Wave 1 shipped a split-brain in reply-notifications.ts (PR #894) — push stopped and the unread badge froze, with nothing logged.",
                }],
            }],
        },
    },
];
