import { FlatCompat } from "@eslint/eslintrc";
import js from "@eslint/js";
import tseslint from "typescript-eslint";

const compat = new FlatCompat({
  baseDirectory: import.meta.dirname,
  recommendedConfig: js.configs.recommended,
});

export default tseslint.config(
  // Global ignores. `scripts/**` holds one-off dev/ops scripts that are in no
  // tsconfig `include`, so the type-aware parser below hard-errors on them
  // ("file was not found in any of the provided project(s)") — which made
  // `eslint .` non-zero for reasons unrelated to the code being linted.
  { ignores: ["lib/**", "bundled-shared/**", "scripts/**", "eslint.config.mjs"] },

  // Base recommended
  js.configs.recommended,

  // eslint-plugin-import via compat wrapper
  ...compat.extends(
    "plugin:import/errors",
    "plugin:import/warnings",
    "plugin:import/typescript",
  ),

  // typescript-eslint recommended
  ...tseslint.configs.recommended,

  // Project config and rule overrides
  {
    languageOptions: {
      ecmaVersion: 2020,
      sourceType: "module",
      parserOptions: {
        project: ["./tsconfig.json", "./tsconfig.dev.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Carry over from previous config
      "quotes": ["error", "double"],
      "import/no-unresolved": "off",
      "max-len": "off",

      // Inlined from eslint-config-google (meaningful rules only)
      "curly": ["error", "multi-line"],
      "guard-for-in": "error",
      "no-caller": "error",
      "no-extend-native": "error",
      "no-extra-bind": "error",
      "no-multi-str": "error",
      "no-new-wrappers": "error",
      "no-throw-literal": "error",
      "prefer-promise-reject-errors": "error",
      "no-var": "error",
      "prefer-const": ["error", { destructuring: "all" }],
      "prefer-rest-params": "error",
      "prefer-spread": "error",
      "one-var": ["error", { var: "never", let: "never", const: "never" }],
      "spaced-comment": ["error", "always"],
      "camelcase": ["error", { properties: "never" }],
      "new-cap": "error",
      "semi": "error",
      "comma-dangle": ["error", "always-multiline"],
      "eol-last": "error",

      // Relaxed TS rules (match web app pattern)
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": "warn",
      "@typescript-eslint/no-unsafe-function-type": "warn",
      "@typescript-eslint/no-empty-object-type": "warn",
    },
  },
);
