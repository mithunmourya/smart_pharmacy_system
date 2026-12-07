// Smart Pharmacy frontend — ESLint 10 flat configuration.
// Keep generated test reports out of source-code linting.
import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig([
  globalIgnores([
    "**/dist/**",
    "**/coverage/**",
    "**/playwright-report/**",
    "**/test-results/**",
    "**/node_modules/**",
    "**/.vite/**",
  ]),

  {
    files: ["**/*.{js,jsx}"],
    extends: [
      js.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: {
      "no-unused-vars": ["error", { varsIgnorePattern: "^[A-Z_]" }],
    },
  },

  // Playwright specs and its configuration run in Node.js, not the browser.
  {
    files: ["e2e/**/*.{js,jsx}", "playwright.config.js"],
    languageOptions: {
      globals: globals.node,
    },
  },

  // These test harnesses intentionally capture the provided context value.
  {
    files: [
      "src/context/AuthProvider.test.jsx",
      "src/context/AuthProvider.chat-token.test.jsx",
    ],
    rules: { "react-hooks/globals": "off" },
  },

  // In-memory JWT validity is checked during provider render to avoid
  // distributing an already expired token; backend still validates every JWT.
  {
    files: ["src/context/AuthProvider.jsx"],
    rules: { "react-hooks/purity": "off" },
  },

  // Existing pages and chat panels synchronously reset *local UI state* on
  // navigation/session changes. Keep all other React Hooks rules enabled;
  // this exception does not affect any new components.
  {
    files: [
      "src/components/Sidebar.jsx",
      "src/pages/chat/AdminChatPanel.jsx",
      "src/pages/chat/DailyChatPanel.jsx",
      "src/pages/dashboard/AdminDashboard.jsx",
      "src/pages/dashboard/CustomerDashboard.jsx",
      "src/pages/dashboard/PharmacistDashboard.jsx",
      "src/test/integration/*.integration.test.jsx",
    ],
    rules: { "react-hooks/set-state-in-effect": "off" },
  },
]);
