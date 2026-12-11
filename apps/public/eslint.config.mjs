import { baseConfig } from "../../eslint-config/base.mjs";
import voxPop from "../../eslint-rules/index.mjs";

const config = [
    {
        ignores: ["dist/", ".astro/", "node_modules/", ".next/", "e2e/", "playwright.config.ts", "playwright-report/", "test-results/"],
    },
    ...baseConfig,
    {
        // Build-time config files run in plain Node, not in the browser or the
        // Workers runtime — `process` is legitimately available there.
        files: ["*.mjs", "*.ts"],
        languageOptions: {
            globals: { process: "readonly", console: "readonly" },
        },
    },
    // Design-token discipline (specs/design-system.md § 6). apps/public is the
    // editorial register, so its colors come from the `.theme-editorial`
    // overlay's ink/rule/surface ramp — same rule, different token names.
    // See the apps/web config for the token gaps these waited on.
    {
        files: ["src/**/*.{ts,tsx}"],
        // Tests name class strings as fixtures; exempt them.
        ignores: ["src/**/*.test.{ts,tsx}"],
        plugins: { "vox-pop": voxPop },
        rules: {
            "vox-pop/no-hardcoded-colors": "error",
            "vox-pop/no-arbitrary-font-size": "error",
        },
    },
    {
        files: ["src/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["firebase-admin", "firebase-admin/*"],
                        message: "apps/public must stay free of the Firebase Admin SDK — it runs as a pure client of the BFF and never needs privileged credentials (and the SDK does not run on workerd). See specs/apps-public-split.md § Gotcha 2 & 9."
                    }
                ]
            }]
        }
    },
];

export default config;
