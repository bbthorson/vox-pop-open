import { RuleTester } from "eslint";
import rule from "./prefer-https-url.mjs";

/**
 * Rule tests for `prefer-https-url`.
 *
 * Run with: `node --test eslint-rules/prefer-https-url.test.mjs`
 */

const ruleTester = new RuleTester();

ruleTester.run("prefer-https-url", rule, {
    valid: [
        "const schema = httpsUrl();",
        "function httpsUrl() { return z.string().trim().url().refine((u) => /^https?:\\/\\//i.test(u)); }",
        "const httpsUrl = () => z.string().url();",
        "const name = z.string().min(1);",
        "const parsed = new URL(myString);",
        "const url = url.toString();",
    ],
    invalid: [
        {
            code: "const schema = z.string().url();",
            errors: [{ messageId: "bareUrl" }],
        },
        {
            code: "const schema = z.string().trim().url();",
            errors: [{ messageId: "bareUrl" }],
        },
        {
            code: "const schema = z.object({ avatarUrl: z.string().url().nullable().optional() });",
            errors: [{ messageId: "bareUrl" }],
        },
        {
            code: "const schema = z.object({ url: z.url() });",
            errors: [{ messageId: "bareUrl" }],
        },
        {
            code: "const schema = zod.url();",
            errors: [{ messageId: "bareUrl" }],
        },
    ],
});
