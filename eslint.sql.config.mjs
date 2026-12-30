import { createRequire } from 'node:module';
import jsdoc from 'eslint-plugin-jsdoc';

const require = createRequire(import.meta.url);
const tsParser = require('@typescript-eslint/parser');
const tsPlugin = require('@typescript-eslint/eslint-plugin');

export default [
	{
		files: ['**/*.ts'],
		languageOptions: {
			parser: tsParser,
			ecmaVersion: 'latest',
			sourceType: 'module',
			parserOptions: {
				project: './tsconfig.sql.json',
			},
		},
		plugins: {
			'@typescript-eslint': tsPlugin,
			jsdoc,
		},
		rules: {
			'no-cond-assign': 'error',
			'@typescript-eslint/no-floating-promises': [
				'error',
				{
					ignoreVoid: true,
				},
			],
			'jsdoc/check-param-names': 'error',
		},
	},
];
