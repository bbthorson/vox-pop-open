import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import rule from "./no-fetch-redirect-error.mjs";

/**
 * Rule tests for `no-fetch-redirect-error`.
 *
 * Run with: `node --test eslint-rules/no-fetch-redirect-error.test.mjs`
 */

const ruleTester = new RuleTester({ languageOptions: { parser: tseslint.parser } });

ruleTester.run("no-fetch-redirect-error", rule, {
    valid: [
        "fetch(url, { redirect: 'manual' });",
        "fetch(url, { redirect: 'follow' });",
        "fetch(url, { redirect });",
        "const r = { status: 'error' };",
        "const r = { redirect: errorMode };",
        "const r = { onRedirect: 'error' };",
        "type T = { redirect: 'error' };",
    ],
    invalid: [
        {
            code: "fetch(url, { redirect: 'error' });",
            errors: [{ messageId: "redirectError" }],
        },
        {
            code: "await fetch(next, { signal, redirect: 'error' });",
            errors: [{ messageId: "redirectError" }],
        },
        {
            code: "fetch(endpoint, { ...payload, redirect: \"error\" });",
            errors: [{ messageId: "redirectError" }],
        },
        {
            code: "new Request(url, { 'redirect': `error` });",
            errors: [{ messageId: "redirectError" }],
        },
        {
            code: "const init: RequestInit = { redirect: 'error' as const };",
            errors: [{ messageId: "redirectError" }],
        },
        {
            code: "const init = { ['redirect']: 'error' } satisfies RequestInit;",
            errors: [{ messageId: "redirectError" }],
        },
    ],
});
