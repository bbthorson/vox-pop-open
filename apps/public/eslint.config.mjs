import js from "@eslint/js";
import tseslint from "typescript-eslint";

const config = [
    {
        ignores: ["dist/", ".astro/", "node_modules/", ".next/"],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        rules: {
            "@typescript-eslint/no-unused-vars": ["warn", {
                argsIgnorePattern: "^_",
                varsIgnorePattern: "^_",
                caughtErrorsIgnorePattern: "^_",
            }],
        },
    },
    {
        // Build-time config files run in plain Node, not in the browser or the
        // Workers runtime — `process` is legitimately available there.
        files: ["*.mjs", "*.ts"],
        languageOptions: {
            globals: { process: "readonly", console: "readonly" },
        },
    },
    {
        files: ["src/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["firebase-admin", "firebase-admin/*"],
                        message: "apps/public must stay free of the Firebase Admin SDK — it runs as a pure client of core-api and never needs privileged credentials. Admin access lives in apps/web. See specs/apps-public-split.md § Gotcha 2 & 9."
                    }
                ]
            }]
        }
    },
];

export default config;
