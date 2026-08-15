import { RuleTester } from "eslint";
import tsParser from "@typescript-eslint/parser";
import rule from "./no-firebase-data-access.mjs";

/**
 * Rule tests for `no-firebase-data-access`.
 *
 * Run with: `node --test eslint-rules/no-firebase-data-access.test.mjs`
 *
 * Uses the TypeScript parser rather than the default: the type-import
 * allowance is a real branch of this rule, and only this parser sets
 * `importKind` on the AST. (Pass the parser's default export — handing
 * RuleTester the module namespace object parses but loses `importKind`,
 * which silently turns every type-import case into a false positive.)
 */

const ruleTester = new RuleTester({
    languageOptions: { parser: tsParser },
});

ruleTester.run("no-firebase-data-access", rule, {
    valid: [
        // The whole point: importing the outbound store instead.
        "import { readOAuthState } from '../../outbound/firebase/atproto-oauth-store.js';",
        "import { mintCustomToken } from '../../outbound/firebase/user-auth.js';",
        // Environment predicate — config, not a data handle.
        "import { isUsingEmulator } from '../../../lib/firebase-admin.js';",
        // Type-only imports carry no runtime coupling.
        "import type { App } from 'firebase-admin/app';",
        "import { type Auth } from 'firebase-admin/auth';",
        // Unrelated modules that merely look similar.
        "import { logger } from '../../../lib/logger.js';",
        "import { getAdminDb } from '../../../lib/not-firebase-admin.js';",
        "import { getAdminDb } from './firebase-admin-helpers.js';",
        // A sibling import of the bootstrap module, but of a non-accessor.
        "import { isUsingEmulator } from './firebase-admin.js';",
        // A named import from the bootstrap module that isn't an accessor.
        "import { somethingElse } from '../../../lib/firebase-admin.js';",
        // Stricter config can still allow an explicitly listed name.
        {
            code: "import { getAdminDb } from '../../../lib/firebase-admin.js';",
            options: [{ handleAccessors: ["getAdminAuth"] }],
        },
        // The outbound-layer configuration: Firestore is the point there, so
        // `getAdminDb` and the SDK packages are fine; only Auth is fenced off.
        {
            code: "import { getAdminDb } from '../../../lib/firebase-admin.js';",
            options: [{ handleAccessors: ["getAdminAuth"], allowPackageImports: true }],
        },
        {
            code: "import admin from 'firebase-admin';",
            options: [{ handleAccessors: ["getAdminAuth"], allowPackageImports: true }],
        },
        {
            code: "import { FieldValue, Timestamp } from 'firebase-admin/firestore';",
            options: [{ handleAccessors: ["getAdminAuth"], allowPackageImports: true }],
        },
    ],
    invalid: [
        {
            code: "import admin from 'firebase-admin';",
            errors: [{ messageId: "firebaseAdminImport" }],
        },
        {
            code: "import { FieldValue } from 'firebase-admin/firestore';",
            errors: [{ messageId: "firebaseAdminImport" }],
        },
        {
            code: "import * as admin from 'firebase-admin';",
            errors: [{ messageId: "firebaseAdminImport" }],
        },
        {
            code: "import { getAdminDb } from '../../../lib/firebase-admin.js';",
            errors: [{ messageId: "handleAccessor" }],
        },
        {
            code: "import { getAdminAuth } from '../../lib/firebase-admin.js';",
            errors: [{ messageId: "handleAccessor" }],
        },
        // Both accessors flagged independently; `isUsingEmulator` rides along fine.
        {
            code: "import { getAdminDb, getAdminAuth, isUsingEmulator } from '../../../lib/firebase-admin.js';",
            errors: [
                { messageId: "handleAccessor" },
                { messageId: "handleAccessor" },
            ],
        },
        // A namespace import can't be checked name-by-name, so it's refused wholesale.
        {
            code: "import * as fb from '../../../lib/firebase-admin.js';",
            errors: [{ messageId: "firebaseAdminImport" }],
        },
        // A module inside `lib/` spells the bootstrap as a sibling — the shape
        // `lib/pending-uploads.ts` and `lib/idempotency.ts` used before their
        // storage moved behind a port.
        {
            code: "import { getAdminDb } from './firebase-admin.js';",
            errors: [{ messageId: "handleAccessor" }],
        },
        // …and with `getAdminStorage` added to the list, as the BFF's
        // pending-upload config does, both halves of that module are fenced.
        {
            code: "import { getAdminDb, getAdminStorage } from './firebase-admin.js';",
            options: [{ handleAccessors: ["getAdminDb", "getAdmin", "getAdminStorage"] }],
            errors: [
                { messageId: "handleAccessor" },
                { messageId: "handleAccessor" },
            ],
        },
        // Opting out of the type-import allowance.
        {
            code: "import type { App } from 'firebase-admin/app';",
            options: [{ allowTypeImports: false }],
            errors: [{ messageId: "firebaseAdminImport" }],
        },
        // …but the Auth accessor is still caught under that same config, which
        // is the whole point of the outbound-layer setup.
        {
            code: "import { getAdminAuth } from '../../../lib/firebase-admin.js';",
            options: [{ handleAccessors: ["getAdminAuth"], allowPackageImports: true }],
            errors: [{ messageId: "handleAccessor" }],
        },
        {
            code: "import { getAdminDb, getAdminAuth } from '../../../lib/firebase-admin.js';",
            options: [{ handleAccessors: ["getAdminAuth"], allowPackageImports: true }],
            errors: [{ messageId: "handleAccessor" }],
        },
        // Opting out of the `isUsingEmulator` allowance.
        {
            code: "import { isUsingEmulator } from '../../../lib/firebase-admin.js';",
            options: [{
                allowedNamedImports: [],
                handleAccessors: ["isUsingEmulator"],
            }],
            errors: [{ messageId: "handleAccessor" }],
        },
    ],
});
