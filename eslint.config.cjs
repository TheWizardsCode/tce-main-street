// ── Root ESLint flat config — Main Street launcher only ─────────────────────
//
// Scope: the launcher's own TypeScript sources (`src/`, `tests/`, `scripts/`
// and the root-level `.ts` files). The `core/` engine submodule is a separate
// repository/checkpoint with its own lint configuration
// (`core/eslint.config.cjs`), so it is ignored here and lint runs inside the
// submodule keep using it unchanged (MS-0MY691RON0053HES).
//
// Deliberate choices, stated once:
//
//   * **Non-type-aware.** The parser is configured *without*
//     `parserOptions.project`. The root `tsconfig.json` excludes
//     `tests/**/*.browser.test.ts`, so a type-aware config would fail on
//     exactly the files this pass must cover; every rule enabled below works
//     without type information.
//   * **Engine-specific rules are not carried over.** `no-direct-sound-play`
//     and the Tone.js import ban protect the *engine's* runtime audio
//     contract. The launcher has no `scene.sound.play()` calls and no Tone.js
//     imports (its audio goes through the engine's SoundManager), so neither
//     rule has anything to bite on here; carrying them over would only add
//     maintenance surface for zero coverage.
//   * **Rules mirror the engine's set** so a finding means the same thing in
//     both repositories, and `eslint-config-prettier` turns off the stylistic
//     rules Prettier already owns.
const tsParser = require('@typescript-eslint/parser');
const tsPlugin = require('@typescript-eslint/eslint-plugin');
const prettierConfig = require('eslint-config-prettier/flat');

module.exports = [
  // Ignore patterns — build artefacts, generated assets and the engine.
  {
    name: 'main-street/ignores',
    ignores: [
      'node_modules/**',
      'dist/**',
      'tmp/**',
      '.tmp/**',
      'coverage/**',
      'results/**',
      'public/assets/**',
      '.worklog/**',
      // Generated VitePress build cache (gitignored); linting it produces
      // spurious findings in machine-generated dependency bundles.
      'docs/.vitepress/cache/**',
      // The engine keeps its own flat config at core/eslint.config.cjs.
      'core/**',
      '**/*.d.ts',
    ],
  },
  // TypeScript sources owned by the launcher.
  {
    name: 'main-street/typescript',
    files: ['src/**/*.ts', 'tests/**/*.ts', 'scripts/**/*.ts', '*.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
    },
    rules: {
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/ban-ts-comment': 'warn',
      'no-console': ['warn', { allow: ['warn', 'error', 'info', 'debug'] }],
    },
  },
  // Plain JavaScript/MJS sources owned by the launcher (asset generators,
  // fixture builders). They print progress to stdout by design.
  {
    name: 'main-street/javascript',
    files: [
      'src/**/*.{js,mjs,cjs}',
      'tests/**/*.{js,mjs,cjs}',
      'scripts/**/*.{js,mjs,cjs}',
    ],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      'no-console': 'off',
    },
  },
  // Build/CLI scripts report to stdout by design. This covers both the
  // top-level `scripts/` helpers and the `src/scripts/**` launcher CLI and
  // generator scripts (card CSV/art generators, balance reports, smoke
  // runners), which print progress and results to stdout intentionally
  // (MS-0MY6ILAHD0011ME8).
  {
    name: 'main-street/scripts-console',
    files: ['scripts/**/*.ts', 'src/scripts/**/*.ts'],
    rules: {
      'no-console': 'off',
    },
  },
  // Test tooling invoked as a CLI tool reports to stdout by design. Kept
  // narrow on purpose: `tests/tooling/root-eslint-config.test.ts` probes
  // this directory with a `__probe__.ts` file to prove `no-console` fires,
  // so a broad `tests/tooling/**` allowance would silently disable that
  // guard. New CLI-style tooling should either take an injectable logger
  // (as `engine-checkout-precheck.ts` does) or be listed here explicitly.
  {
    name: 'main-street/tests-tooling-console',
    files: ['tests/tooling/engine-checkout-precheck.ts'],
    rules: {
      'no-console': 'off',
    },
  },
  // Stylistic rules belong to Prettier.
  prettierConfig,
];