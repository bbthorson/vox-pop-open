import js from "@eslint/js";
import tseslint from "typescript-eslint";
import voxPop from "../eslint-rules/index.mjs";

/**
 * The shared ESLint baseline every workspace in this monorepo starts from.
 *
 * ## Why this exists
 *
 * All thirteen workspace configs opened with the same four lines — an `ignores`
 * block, `js.configs.recommended`, `tseslint.configs.recommended`, and a
 * `no-explicit-any` / `no-unused-vars` pair — and then drifted. Six workspaces
 * pinned a different `eslint` range than the other seven; `no-unused-vars` was
 * a bare `"warn"` in two packages and a three-option object in a third, so the
 * same `catch (_err)` was clean in one package and flagged in its neighbour.
 * None of that was a decision anyone made.
 *
 * What is genuinely per-package — the `no-restricted-imports` boundary each one
 * defends — stays in that package's config, where the rationale lives next to
 * the rule. This file is only the floor.
 *
 * ## The two repo-wide vox-pop rules
 *
 * `prefer-https-url` and `no-firebase-data-access` are here rather than opted
 * into per workspace, because both encode invariants CLAUDE.md states about the
 * *repository*, not about one layer:
 *
 *   - **`no-firebase-data-access`** was enabled in **zero** configs before this
 *     file existed, despite `firebase-admin` being documented as banned and
 *     unable to run on workerd at all. The rule and its tests were written and
 *     then never wired to anything. Repo-wide is what the documented ban
 *     actually means, and it costs nothing today: no source file imports
 *     `firebase-admin`. Note it does NOT touch the `firebase/*` client SDK —
 *     FCM's `firebase/app` + `firebase/messaging` are untouched, which is why
 *     this can be a floor rather than a per-package opt-in.
 *
 *   - **`prefer-https-url`** ran only in `packages/shared`, so the bare
 *     `z.string().url()` it exists to forbid — it accepts `javascript:` and
 *     `data:` — was unpoliced in every app.
 *
 * A rule that is enabled nowhere is documentation, not enforcement.
 */

/** Build artefacts and vendored trees no workspace should lint. */
export const sharedIgnores = [
    "dist/",
    "node_modules/",
    ".next/",
    ".open-next/",
    "coverage/",
];

/**
 * `_`-prefixed bindings are the repo's existing convention for "deliberately
 * unused" — `catch (_err)` and destructured-and-dropped props both appear in
 * the tree. Spelled out here once so every workspace agrees on it.
 */
export const unusedVarsOptions = {
    argsIgnorePattern: "^_",
    varsIgnorePattern: "^_",
    caughtErrorsIgnorePattern: "^_",
};

/**
 * The baseline. Spread it first, then add the workspace's own boundary rules:
 *
 *   import { baseConfig } from "../../eslint-config/base.mjs";
 *   export default [
 *       ...baseConfig,
 *       { rules: { "no-restricted-imports": [...] } },
 *   ];
 */
export const baseConfig = [
    { ignores: sharedIgnores },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        plugins: { "vox-pop": voxPop },
        rules: {
            "vox-pop/prefer-https-url": "error",
            // The rule's default guidance points at `adapters/outbound/firebase/`,
            // which was the right advice when it policed one layer of the BFF.
            // Repo-wide the answer is not "move it" but "there is nowhere to
            // move it to" — firebase-admin does not run on workerd at all.
            "vox-pop/no-firebase-data-access": ["error", {
                guidance:
                    "`firebase-admin` is banned repo-wide: it does not run on workerd, " +
                    "and every deployable here is a Cloudflare Worker. App data lives in " +
                    "Neon Postgres and blobs in R2 — reach for those bindings instead.",
            }],
            "@typescript-eslint/no-explicit-any": "warn",
            "@typescript-eslint/no-unused-vars": ["warn", unusedVarsOptions],
        },
    },
];

export default baseConfig;
