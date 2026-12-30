import fs from 'node:fs';
import { createRequire } from 'node:module';
import jsdoc from 'eslint-plugin-jsdoc';

const require = createRequire(import.meta.url);
const tsParser = require('@typescript-eslint/parser');
const tsPlugin = require('@typescript-eslint/eslint-plugin');
const headerPlugin = require('eslint-plugin-header');
const localPlugin = require('./.eslintplugin/index.js');
const jsonc = require('./extensions/configuration-editing/node_modules/jsonc-parser');

// eslint-plugin-header@3.1.1 lacks meta.schema and calls removed context.getSourceCode() in ESLint 10.
if (headerPlugin.rules?.header) {
	const origHeader = headerPlugin.rules.header;
	headerPlugin.rules.header = {
		...origHeader,
		meta: { ...origHeader.meta, schema: false },
		create(context) {
			const compatContext = Object.create(context, {
				getSourceCode: { value: () => context.sourceCode },
				getFilename: { value: () => context.filename },
			});
			return origHeader.create(compatContext);
		},
	};
}
for (const rule of Object.values(localPlugin.rules || {})) {
	if (rule && rule.meta && rule.meta.schema === undefined) {
		rule.meta.schema = false;
	}
}

const ignores = fs.readFileSync('.eslintignore', 'utf8')
	.split(/\r?\n/)
	.map(line => line.trim())
	.filter(line => line && !line.startsWith('#'));

const legacyConfig = jsonc.parse(fs.readFileSync('.eslintrc.json', 'utf8'));

const localRuleNames = new Set(Object.keys(localPlugin.rules || {}));
const removedRules = new Set([
	'no-buffer-constructor',
	'no-extra-semi',
	'no-return-await',
	'semi',
	'@typescript-eslint/semi',
]);

function normalizeRules(rules = {}) {
	const out = {};
	for (const [name, value] of Object.entries(rules)) {
		if (removedRules.has(name)) {
			continue;
		}
		if (localRuleNames.has(name)) {
			out[`local/${name}`] = value;
		} else {
			out[name] = value;
		}
	}
	return out;
}

const basePlugins = {
	'@typescript-eslint': tsPlugin,
	jsdoc,
	header: headerPlugin,
	local: localPlugin,
};

export default [
	{ ignores },
	{
		files: ['**/*.{ts,tsx,js,mjs,cjs}'],
		languageOptions: {
			parser: tsParser,
			ecmaVersion: 'latest',
			sourceType: 'module',
		},
		plugins: basePlugins,
		rules: normalizeRules(legacyConfig.rules),
	},
	...(legacyConfig.overrides || []).map(override => ({
		files: Array.isArray(override.files) ? override.files : [override.files],
		rules: normalizeRules(override.rules),
	})),
];
