import { FlatCompat } from "@eslint/eslintrc";
import js from "@eslint/js";
import tseslint from "typescript-eslint";

const compat = new FlatCompat({
    baseDirectory: import.meta.dirname,
    recommendedConfig: js.configs.recommended,
    allConfig: js.configs.all,
});

const config = [
    {
        ignores: ["dist/", "functions/", "**/functions/**", ".next/", "node_modules/", "coverage/", ".firebase/", "next-env.d.ts", "e2e/", "scripts/", "playwright-report/", "test-results/"],
    },
    ...compat.extends("next/core-web-vitals"),
    ...tseslint.configs.recommended,
    {
        rules: {
            "@typescript-eslint/no-explicit-any": "warn",
            "@typescript-eslint/no-unused-vars": "warn",
            "@typescript-eslint/no-unsafe-function-type": "warn",
            "@typescript-eslint/no-empty-object-type": "warn"
        }
    }
];

export default config;
