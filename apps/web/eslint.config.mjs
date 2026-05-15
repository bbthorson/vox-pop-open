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
            "@typescript-eslint/no-unused-vars": ["warn", {
                "argsIgnorePattern": "^_",
                "varsIgnorePattern": "^_",
                "caughtErrorsIgnorePattern": "^_"
            }],
            "@typescript-eslint/no-unsafe-function-type": "warn",
            "@typescript-eslint/no-empty-object-type": "warn"
        }
    },
    // Decoupling boundary: Server Components must not import from `services/*` directly.
    // All data access goes through `serverProxy`. See specs/decoupling-migration.md.
    {
        files: [
            "src/app/**/page.tsx",
            "src/app/**/layout.tsx",
            "src/app/**/opengraph-image.tsx",
            "src/app/**/twitter-image.tsx",
            "src/app/**/icon.tsx",
            "src/app/**/apple-icon.tsx",
            "src/app/**/not-found.tsx",
        ],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["@/services/*", "@/services"],
                        message: "Server Components must use `serverProxy` from '@/lib/api/server-proxy' instead of importing from '@/services/*'. See specs/decoupling-migration.md."
                    },
                    {
                        group: ["firebase-admin", "firebase-admin/*", "@/lib/firebase/admin"],
                        message: "Server Components must not import `firebase-admin` or the admin wrapper directly. Use `verifySessionCookie` from '@/lib/auth/session-verifier' for sessions; any other admin need should be exposed through a portable interface. See specs/decoupling-migration.md."
                    }
                ]
            }]
        }
    }
];

export default config;
