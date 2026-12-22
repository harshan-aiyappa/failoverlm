import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig([
  // web/ is the v1.1 console: its own package, linted by its own config (web/eslint.config.mjs).
  { ignores: ["node_modules/", "dist/", "coverage/", "web/"] },
  js.configs.recommended,
  tseslint.configs.recommended,
]);
