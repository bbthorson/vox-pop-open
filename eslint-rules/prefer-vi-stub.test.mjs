import { RuleTester } from "eslint";
import tsParser from "@typescript-eslint/parser";
import rule from "./prefer-vi-stub.mjs";

/**
 * Rule tests for `prefer-vi-stub`.
 *
 * Run with: `node --test eslint-rules/prefer-vi-stub.test.mjs`
 *
 * TypeScript parser because the real targets are .ts test files, and the
 * `(globalThis as any).fetch = …` unwrapping is a TS-only AST shape.
 */

const ruleTester = new RuleTester({
    languageOptions: { parser: tsParser },
});

ruleTester.run("prefer-vi-stub", rule, {
    valid: [
        // Module scope: a module that reads env at import time needs it set
        // before the file's `await import(...)`.
        "process.env.SYSTEM_AUTH_TOKEN = 'x'.repeat(32);",
        "delete process.env.DATABASE_URL;",
        // The sanctioned forms.
        "beforeEach(() => { vi.stubEnv('SYSTEM_AUTH_TOKEN', 'tok'); });",
        "it('unsets', () => { vi.stubEnv('ADMIN_DIDS', undefined); });",
        "beforeEach(() => { vi.stubGlobal('fetch', vi.fn()); });",
        // Reading is fine anywhere.
        "it('reads', () => { const v = process.env.NODE_ENV; });",
        // Not a global object.
        "it('local', () => { const deps = {}; deps.fetch = vi.fn(); });",
        // Deeper chains on window (prototype shims) are not a global reassignment.
        "beforeEach(() => { window.HTMLElement.prototype.scrollIntoView = vi.fn(); });",
    ],
    invalid: [
        {
            code: "beforeEach(() => { process.env.SYSTEM_AUTH_TOKEN = 'tok'; });",
            errors: [{ messageId: "envAssign", data: { name: "SYSTEM_AUTH_TOKEN" } }],
        },
        {
            code: "it('x', () => { process.env['ADMIN_HOST'] = 'admin.test'; });",
            errors: [{ messageId: "envAssign", data: { name: "ADMIN_HOST" } }],
        },
        {
            code: "afterEach(() => { delete process.env.ADMIN_DIDS; });",
            errors: [{ messageId: "envDelete", data: { name: "ADMIN_DIDS" } }],
        },
        {
            code: "function withEnv() { process.env.NODE_ENV = 'production'; }",
            errors: [{ messageId: "envAssign" }],
        },
        {
            code: "afterEach(() => { process.env = { ...ORIGINAL_ENV }; });",
            errors: [{ messageId: "envReplace" }],
        },
        {
            // Module scope too: the swap outlives the line that made it.
            code: "process.env = { ...process.env, X: '1' };",
            errors: [{ messageId: "envReplace" }],
        },
        {
            code: "globalThis.fetch = vi.fn();",
            errors: [{ messageId: "globalAssign", data: { name: "fetch" } }],
        },
        {
            code: "beforeEach(() => { global.fetch = fetchMock as unknown as typeof fetch; });",
            errors: [{ messageId: "globalAssign", data: { name: "fetch" } }],
        },
        {
            code: "it('x', () => { (globalThis as any).Request = FakeRequest; });",
            errors: [{ messageId: "globalAssign", data: { name: "Request" } }],
        },
    ],
});
