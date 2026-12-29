import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import ts from "typescript-eslint";

const testCall = { from: "package", name: ["test", "describe", "it"], package: "node:test" };

export default defineConfig(
  globalIgnores(["dist/", "build/", "data/", "private/", ".claude/"]),
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  js.configs.recommended,
  {
    rules: {
      "prefer-const": ["error", { destructuring: "all" }],
      // Text from PDF statements contains control characters.
      "no-control-regex": "off",
    },
  },
  {
    files: ["**/*.ts"],
    extends: [ts.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { projectService: { allowDefaultProject: [".agents/skills/*.ts", ".agents/skills/*/scripts/*.ts"] } },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": ["error", { allowForKnownSafeCalls: [testCall] }],
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }],
      // JSON from banks, files and SQLite is `any` until validateLedger or a parser has checked it.
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      // Values of unknown type become text on purpose: form fields, cells of a statement, escaped HTML.
      "@typescript-eslint/no-base-to-string": "off",
      // The server's stores are closures, so their functions work without `this`.
      "@typescript-eslint/unbound-method": "off",
    },
  },
  {
    files: ["tests/**"],
    rules: {
      // A fake of an async function needs no await of its own, and a failing fake server fails its test.
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/no-misused-promises": "off",
    },
  },
  {
    files: ["src/service-worker.js"],
    // TypeScript checks the names in every other file.
    rules: { "no-undef": "off" },
  },
);
