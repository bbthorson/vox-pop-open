import { RuleTester } from "eslint";
import rule from "./no-arbitrary-font-size.mjs";

/**
 * Rule tests for `no-arbitrary-font-size`.
 *
 * Run with: `node --test eslint-rules/no-arbitrary-font-size.test.mjs`
 */

const ruleTester = new RuleTester();

ruleTester.run("no-arbitrary-font-size", rule, {
    valid: [
        // The sanctioned type scale.
        "const c = 'text-xs text-muted-foreground';",
        "const c = 'text-sm font-medium';",
        "const c = 'text-base';",
        "const c = 'text-lg font-heading';",
        "const c = 'text-2xl font-bold leading-tight';",

        // Arbitrary values on non-font-size utilities are out of scope.
        "const c = 'tracking-[0.08em] uppercase';",
        "const c = 'w-[280px] h-[44px]';",
        "const c = 'max-h-[300px] rounded-lg';",
        "const c = 'grid-cols-[1fr_auto] gap-3';",
        "const c = 'leading-[1.15]';",

        // `text-[...]` holding a color, not a size — no-hardcoded-colors owns these.
        "const c = 'text-[hsl(12_86%_45%)]';",
        "const c = 'text-[#F65831]';",
        "const c = 'text-[var(--custom-size)]';",

        // A color token that happens to start with `text-`.
        "const c = 'text-ink-subtle text-primary';",

        // The preset's named fluid sizes.
        "const c = 'text-display text-ink-strong';",
        "const c = 'text-display-hero';",
        "const c = 'text-title leading-editorial';",

        // Size functions on non-font-size utilities are out of scope.
        "const c = 'w-[clamp(10rem,50vw,20rem)] h-[calc(100dvh-4rem)]';",
        "const c = 'size-[min(78vw,22rem)]';",
    ],
    invalid: [
        {
            code: "const c = 'text-[10px] uppercase tracking-wider';",
            errors: [{ messageId: "arbitrarySize", data: { match: "text-[10px]" } }],
        },
        {
            code: "const c = 'text-[11px] text-muted-foreground text-center';",
            errors: [{ messageId: "arbitrarySize" }],
        },
        {
            code: "const c = 'font-heading font-bold text-[0.8125rem] uppercase';",
            errors: [{ messageId: "arbitrarySize", data: { match: "text-[0.8125rem]" } }],
        },
        {
            code: "const c = 'text-[13px] font-bold';",
            errors: [{ messageId: "arbitrarySize" }],
        },
        {
            code: "const c = 'text-[0.65rem] tracking-[0.18em]';",
            errors: [{ messageId: "arbitrarySize" }],
        },
        {
            code: "const c = 'md:text-[14px]';",
            errors: [{ messageId: "arbitrarySize" }],
        },
        {
            code: "const c = 'text-[length:14px]';",
            errors: [{ messageId: "arbitrarySize" }],
        },
        {
            code: "const c = `base ${x} text-[10px]`;",
            errors: [{ messageId: "arbitrarySize" }],
        },
        {
            code: "const c = cn('text-[10px] uppercase tracking-wider', textClass[status]);",
            errors: [{ messageId: "arbitrarySize" }],
        },
        // Fluid sizes: the kind that used to slip past.
        {
            code: "const c = 'text-[clamp(1.5rem,3vw+1rem,2.25rem)]';",
            errors: [{ messageId: "arbitrarySize", data: { match: "text-[clamp(1.5rem,3vw+1rem,2.25rem)]" } }],
        },
        {
            code: "const c = 'leading-tight text-[calc(1rem+2vw)]';",
            errors: [{ messageId: "arbitrarySize" }],
        },
        {
            code: "const c = 'md:text-[min(4vw,2rem)]';",
            errors: [{ messageId: "arbitrarySize" }],
        },
        {
            code: "const c = 'text-[length:max(1rem,2vw)]';",
            errors: [{ messageId: "arbitrarySize" }],
        },
    ],
});
