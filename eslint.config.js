import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const message = 'This package must stay pure: no I/O, clock or randomness.';

const forbiddenImports = (regex, message) => ({
  'no-restricted-imports': ['error', { patterns: [{ regex, message }] }],
});

export default defineConfig(
  globalIgnores(['**/dist/', '**/coverage/', '.data/', '.tmp/']),
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    files: ['packages/web/src/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
  },
  {
    files: [
      'packages/engine/src/**/*.ts',
      'packages/exchange/src/**/*.ts',
      'packages/protocol/src/**/*.ts',
    ],
    rules: {
      'no-restricted-globals': [
        'error',
        ...[
          'Date',
          'performance',
          'crypto',
          'process',
          'console',
          'fetch',
          'setTimeout',
          'setInterval',
          'setImmediate',
          'queueMicrotask',
          'globalThis',
        ].map((name) => ({ name, message })),
      ],
      'no-restricted-properties': ['error', { object: 'Math', property: 'random', message }],
    },
  },
  {
    files: ['packages/engine/src/**/*.ts'],
    rules: forbiddenImports('^(?!\\./)', 'The engine has no runtime dependencies.'),
  },
  {
    files: ['packages/exchange/src/**/*.ts'],
    rules: forbiddenImports(
      '^(?!\\./|@tickforge/engine$)',
      'The exchange core depends only on the engine.',
    ),
  },
);
