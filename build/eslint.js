/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const { ESLint } = require('eslint');
const { eslintFilter } = require('./filters');

async function eslint() {
	const linter = new ESLint({
		overrideConfigFile: 'eslint.config.mjs',
	});
	const results = await linter.lintFiles(eslintFilter);
	const formatter = await linter.loadFormatter('compact');
	const output = await formatter.format(results);
	if (output) {
		console.log(output);
	}
	const hasErrorsOrWarnings = results.some(r => r.errorCount > 0 || r.warningCount > 0);
	if (hasErrorsOrWarnings) {
		throw new Error('eslint failed with warnings and/or errors');
	}
}

if (require.main === module) {
	eslint().catch((err) => {
		console.error();
		console.error(err);
		process.exit(1);
	});
}

module.exports = eslint;
