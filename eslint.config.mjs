// Flat ESLint config.
//
// eslint-config-next 16 ships native flat configs, so we spread them directly
// instead of going through the @eslint/eslintrc `FlatCompat` bridge (which, under
// ESLint 9, tried to JSON.stringify a circular plugin reference and aborted).
//
// The previous hand-rolled config registered only the @next/next plugin and had
// no `files` glob, so ESLint 9 treated every .ts/.tsx file as unmatched and
// `eslint src` reported "all files are ignored" — lint was a silent no-op. The
// `next` preset below declares `files: **/*.{js,jsx,mjs,ts,tsx,mts,cts}` and
// brings: @next/next recommended + core-web-vitals, react, react-hooks,
// jsx-a11y, import, and (via /typescript) typescript-eslint recommended.
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

const eslintConfig = [
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      "out/**",
      "build/**",
      "coverage/**",
      "next-env.d.ts",
      // The Expo app has its own toolchain (pnpm, its own tsconfig) and is
      // type-checked by its own CI job; the root ESLint must not reach into it.
      "mobile/**",
      "Mobile UI/**",
      "certificates/**",
      "private/**",
    ],
  },
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    rules: {
      "@next/next/no-page-custom-font": "off",
      // Marketing copy is full of apostrophes; escaping them is pure noise.
      "react/no-unescaped-entities": "off",
      // Allow intentionally-unused args/vars when prefixed with `_`.
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      // eslint-plugin-react-hooks v7 adds React-Compiler-oriented rules. They
      // flag legitimate patterns this codebase relies on (syncing form state
      // from props in an effect, reading Date.now() during render for
      // relative timestamps, etc.). Surface them as warnings so they can be
      // burned down incrementally without blocking CI; the classic
      // rules-of-hooks stays an error.
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/static-components": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
      "react-hooks/incompatible-library": "warn",
      "react-hooks/use-memo": "warn",
      "react-hooks/globals": "warn",
      "react-hooks/error-boundaries": "warn",
      "react-hooks/unsupported-syntax": "warn",
      "react-hooks/config": "warn",
      "react-hooks/gating": "warn",
    },
  },
  {
    // Pre-existing style debt in modules maintained by other workstreams
    // (money/import pipeline, auth, shared utils). Kept visible as warnings
    // so lint gates CI today; promote back to errors once burned down.
    files: [
      "src/app/api/{transactions,holdings,accounts,budgets,goals,auth}/**",
      "src/lib/import/**",
      "src/lib/{recomputeBalance,mongoTransaction,money,rateLimit,mobileAuth,authOptions,crypto}.ts",
      "src/validations/**",
      "src/utils/**",
      "src/proxy.ts",
    ],
    rules: {
      "prefer-const": "warn",
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  {
    // Node scripts / config files are CommonJS-or-ESM utilities, not app code.
    files: ["scripts/**/*.{js,mjs}", "*.config.{js,mjs,ts}"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
];

export default eslintConfig;
