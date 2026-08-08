import { RuleTester } from "eslint";
import rule from "./no-hardcoded-colors.mjs";

/**
 * Rule tests for `no-hardcoded-colors`.
 *
 * Run with: `node --test eslint-rules/no-hardcoded-colors.test.mjs`
 */

const ruleTester = new RuleTester();

ruleTester.run("no-hardcoded-colors", rule, {
    valid: [
        // Semantic tokens — the whole point.
        "const c = 'text-primary bg-success border-destructive';",
        "const c = 'bg-surface-raised text-ink-strong border-rule';",
        "const c = 'bg-accent/15 border-l-primary hover:bg-accent/10';",
        "const c = 'text-muted-foreground bg-muted/50';",

        // Token-derived utilities that merely *contain* a palette-ish word.
        "const c = 'bg-background text-foreground';",
        "const c = 'text-accent-foreground';",

        // Non-color arbitrary values are this rule's business to ignore —
        // font sizes belong to no-arbitrary-font-size.
        "const c = 'text-[0.8125rem] tracking-[0.08em]';",
        "const c = 'w-[280px] max-h-[90vh] grid-cols-[1fr_auto]';",
        "const c = 'text-[var(--custom)]';",

        // Prose containing a `#` must not read as a hex color.
        "const note = 'See PR #514 for the rationale.';",
        "const note = 'React #418 hydration mismatch';",
        "const id = '#dashboard-panel';",

        // Numbers that merely look hex-adjacent.
        "const n = '#12345';",
    ],
    invalid: [
        {
            code: "const c = 'bg-emerald-500/10 text-emerald-600';",
            errors: [{ messageId: "paletteClass", data: { match: "bg-emerald-500" } }],
        },
        {
            code: "const c = 'dark:text-emerald-400';",
            errors: [{ messageId: "paletteClass" }],
        },
        {
            code: "const c = 'text-green-600';",
            errors: [{ messageId: "paletteClass" }],
        },
        {
            code: "const c = 'hover:border-sky-300 p-2';",
            errors: [{ messageId: "paletteClass" }],
        },
        {
            code: "const c = 'bg-white shadow-sm';",
            errors: [{ messageId: "absoluteClass", data: { match: "bg-white" } }],
        },
        {
            code: "const c = 'bg-black/40 rounded-full';",
            errors: [{ messageId: "absoluteClass" }],
        },
        {
            code: "const c = 'border-white/20 backdrop-blur-xl';",
            errors: [{ messageId: "absoluteClass" }],
        },
        {
            code: "const c = 'theme-editorial bg-[hsl(34_36%_97%)] px-6 py-7';",
            errors: [{ messageId: "arbitraryColorClass" }],
        },
        {
            code: "const c = 'text-[hsl(12_86%_45%)] underline';",
            errors: [{ messageId: "arbitraryColorClass" }],
        },
        {
            code: "const c = 'border-[#F65831]';",
            errors: [{ messageId: "arbitraryColorClass" }],
        },
        {
            code: "const FALLBACK_PRIMARY = '#F65831';",
            errors: [{ messageId: "bareHex", data: { match: "#F65831" } }],
        },
        {
            code: "const meta = { color: '#0A0F1A' };",
            errors: [{ messageId: "bareHex" }],
        },
        {
            code: "const c = '#fff';",
            errors: [{ messageId: "bareHex" }],
        },
        // Template literals: the static chunks get linted too.
        {
            code: "const c = `flex ${gap} bg-white`;",
            errors: [{ messageId: "absoluteClass" }],
        },
        // Class strings inside cn()/cva() variant maps are covered because the
        // rule walks every string literal, not just `className={...}`.
        {
            code: "const v = cn('rounded', isActive && 'bg-red-500');",
            errors: [{ messageId: "paletteClass" }],
        },
        {
            code: "const variants = { active: 'text-blue-600', idle: 'text-muted-foreground' };",
            errors: [{ messageId: "paletteClass" }],
        },
        // One class, one error — not four.
        {
            code: "const c = 'bg-red-500 bg-white text-[#fff]';",
            errors: 1,
        },
    ],
});
