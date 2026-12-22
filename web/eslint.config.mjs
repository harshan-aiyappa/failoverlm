import js from "@eslint/js";
import nextPlugin from "@next/eslint-plugin-next";
import reactHooks from "eslint-plugin-react-hooks";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

/**
 * ESLint 10 with Next's own rules and the React hooks rules. eslint-config-next isn't used: three of
 * its plugins don't support ESLint 10 yet, and ESLint 9 is out of support. Accessibility is checked
 * by axe in the end-to-end tests instead of jsx-a11y.
 */
export default defineConfig([
  globalIgnores([".next/", "node_modules/", "next-env.d.ts", "playwright-report/", "test-results/", ".local-stack/", "coverage/"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    files: ["**/*.{ts,tsx,mjs}"],
    plugins: { "@next/next": nextPlugin },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs["core-web-vitals"].rules,
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
    },
  },
]);
