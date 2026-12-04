import { defineConfig, globalIgnores } from 'eslint/config';
import security from 'eslint-plugin-security';
import ts from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['dist/', 'node_modules/', 'contract/', 'src/api/schema.d.ts']),
  ...ts.configs.recommended,
  {
    files: ['src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    plugins: { security },
    rules: {
      ...Object.fromEntries(
        Object.keys(security.configs.recommended.rules).map((rule) => [rule, 'error'])
      ),
      'security/detect-object-injection': 'off',
      'no-console': 'error'
    }
  },
  {
    files: ['src/**/*.ts', 'tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'max-lines': ['error', { max: 330, skipBlankLines: false, skipComments: false }]
    }
  }
);
