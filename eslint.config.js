import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // practice/ is a separate project (its own package.json); it is linted and analysed by no one.
  // .test-tmp/ is git-ignored scratch space (test settings files, target checkouts with their own ESLint configs).
  { ignores: ['coverage/', 'node_modules/', 'state/', 'runs/', 'practice/', '.test-tmp/'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['**/*.js'],
    ...tseslint.configs.disableTypeChecked,
  },
);
