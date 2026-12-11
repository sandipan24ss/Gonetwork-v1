import js from "@eslint/js";
import globals from "globals";
import importPlugin from "eslint-plugin-import";

export default [
  js.configs.recommended,
  {
    files: ["assets/**/*.js"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      /* GNSession is set by assets/session.js, a classic script that runs before every module */
      globals: { ...globals.browser, GNSession: "readonly" },
    },
    plugins: { import: importPlugin },
    rules: {
      "no-unused-vars": ["warn", { args: "none" }],
      /* a missing named export kills the whole ES module, so the page renders nothing */
      "import/named": "error",
      "import/no-unresolved": ["error", { ignore: ["^https?://"] }],
    },
  },
  { files: ["assets/a11y.js", "assets/session.js"], languageOptions: { sourceType: "script" } },
  /* the service worker runs in its own global scope */
  {
    files: ["sw.js"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "script",
      globals: { ...globals.serviceworker },
    },
  },
  {
    files: ["tests/**/*.mjs", "scripts/**/*.mjs"],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser, axe: "readonly" },
    },
  },
];
