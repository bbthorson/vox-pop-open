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
        ignores: [".next/", "node_modules/", "next-env.d.ts"],
    },
    ...compat.extends("next/core-web-vitals"),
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
    // Public-app purity guard. apps/public is a pure HTTP client of core-api +
    // a browser-side responder-auth surface. It must NOT import the Firebase
    // ADMIN SDK (privileged server credential) — admin stays in apps/web (see
    // specs/apps-public-split.md § Gotcha 2 + 9). The browser firebase SDK is
    // allowed (responder phone-OTP), so only `firebase-admin` is banned.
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
